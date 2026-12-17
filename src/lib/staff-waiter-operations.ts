import { lockAndReadShift } from '@/lib/financial-shift-lock'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { activeTableOrderWhere } from '@/lib/table-order-policy'
import { ROLE, hasAtLeast, requiresOperationalShift } from '@/lib/authz'
import { staffCanAccessBranch, type StaffSession } from '@/lib/session'
import { getOpenShift } from '@/lib/staff-shifts'
import { notifyRole, notifyUser } from '@/lib/notifications'
import { reserveOrderInventory, reserveOrderItemInventory, StockError } from '@/lib/staff-inventory-engine'
import { OrderError, requireUnpaidOrder, lockCashierAccount, isOrderStatus } from '@/lib/staff-orders'
import { centsText, invoiceDiscountKind, invoiceDiscountValue, recalculateOpenOrderInvoice } from '@/lib/invoice-recalculation'

const idSchema = z.string().regex(/^\d+$/)
const reasonSchema = z.string().trim().min(3).max(255)
const transferSchema = z.object({ tableId: idSchema, reason: reasonSchema })
const reassignSchema = z.object({ waiterId: z.string().uuid(), reason: reasonSchema.optional(), expectedUpdatedAt: z.string().datetime().optional(), previousWaiterId: z.string().uuid().nullable().optional() })
const rejectSchema = z.object({ reason: reasonSchema })
const handoverSchema = z.object({ recipientWaiterId: z.string().uuid(), notes: z.string().trim().max(500).optional() })
const tableTransferRequestSchema = z.object({
  tableId: idSchema,
  recipientWaiterId: z.string().uuid(),
  notes: z.string().trim().max(500).optional(),
})

/** Pure policy helpers keep the high-risk state rules testable without a DB. */
export function isTransferEligible(status: string, paymentStatus: string): boolean {
  return ['new', 'preparing', 'ready'].includes(status) && paymentStatus === 'unpaid'
}

export function requiresEmergencyServing(role: string, responsibleWaiterId: string | null, actorId: string): boolean {
  return role === ROLE.WAITER && responsibleWaiterId !== actorId
}

async function requireOperationalShift(session: StaffSession, branchId: bigint) {
  if (!requiresOperationalShift(session.role)) return null
  if (!staffCanAccessBranch(session, branchId)) throw new OrderError('Forbidden', 403)
  const shift = await getOpenShift(session.id, branchId)
  if (!shift) throw new OrderError('An open shift is required', 409)
  return shift
}

function requireWaiter(session: StaffSession) {
  if (session.role !== ROLE.WAITER) throw new OrderError('Waiter role required', 403)
}

async function eligibleWaiter(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], id: string, branchId: bigint) {
  const user = await tx.user.findFirst({ where: { id, branchId, isActive: true, deletedAt: null, role: { slug: ROLE.WAITER } }, select: { id: true, name: true } })
  if (!user) throw new OrderError('Receiving waiter is not eligible for this branch', 422)
  const shift = await tx.shift.findFirst({ where: { cashierId: id, branchId, status: 'open' }, select: { id: true } })
  if (!shift) throw new OrderError('Receiving waiter must have an open shift', 409)
  return user
}

/** First waiter to claim a pending QR order becomes its current owner. */
export async function claimQrOrder(session: StaffSession, orderIdRaw: string) {
  requireWaiter(session)
  if (!idSchema.safeParse(orderIdRaw).success) throw new OrderError('Order not found', 404)
  const orderId = BigInt(orderIdRaw)
  const preflight = await prisma.order.findUnique({ where: { id: orderId }, select: { branchId: true } })
  if (!preflight) throw new OrderError('Order not found', 404)
  await requireOperationalShift(session, preflight.branchId)
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ branch_id: bigint; source: string; status: string; sent_to_kitchen_at: Date | null; responsible_waiter_id: string | null }[]>`
      SELECT branch_id, source, status, sent_to_kitchen_at, responsible_waiter_id FROM orders WHERE id = ${orderId} FOR UPDATE`
    const row = rows[0]
    if (!row || !staffCanAccessBranch(session, row.branch_id)) throw new OrderError('Order not found', 404)
    if (row.source !== 'qr' || row.status !== 'pending' || row.sent_to_kitchen_at) throw new OrderError('Only pending QR orders can be claimed', 409)
    if (row.responsible_waiter_id && row.responsible_waiter_id !== session.id) throw new OrderError('QR order is already claimed', 409)
    if (row.responsible_waiter_id === session.id) return { id: orderIdRaw, claimed: true, idempotent: true }
    await tx.order.update({ where: { id: orderId }, data: { responsibleWaiterId: session.id, qrClaimedAt: new Date() } })
    await tx.orderResponsibilityHistory.create({ data: { orderId, branchId: row.branch_id, assignedToId: session.id, assignedById: session.id, source: 'qr_claim', reason: 'QR order claimed by waiter' } })
    await tx.auditLog.create({ data: { userId: session.id, branchId: row.branch_id, action: 'waiter.qr_claim', entityType: 'order', entityId: orderId } })
    return { id: orderIdRaw, claimed: true, idempotent: false }
  })
}

/** Approval reserves stock and dispatches a claimed QR order atomically.
 * If the table already has an open dine-in order, QR items are appended to
 * that order and the pending QR order is cancelled. Otherwise the pending
 * QR order transitions to 'new' and is dispatched to the kitchen.
 */
export async function approveQrOrder(session: StaffSession, orderIdRaw: string, input?: unknown) {
  requireWaiter(session)
  if (!idSchema.safeParse(orderIdRaw).success) throw new OrderError('Order not found', 404)
  const orderId = BigInt(orderIdRaw)
  const preflight = await prisma.order.findUnique({ where: { id: orderId }, select: { branchId: true, cafeTableId: true } })
  if (!preflight) throw new OrderError('Order not found', 404)
  await requireOperationalShift(session, preflight.branchId)

  const parsedInput = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const idempotencyKey = typeof parsedInput.idempotencyKey === 'string' ? parsedInput.idempotencyKey.trim() || null : null

  return prisma.$transaction(async (tx) => {
    // Same physical-table lock as POS creation, before source/target order locks.
    await tx.$queryRaw`SELECT id FROM cafe_tables WHERE id = ${preflight.cafeTableId} AND branch_id = ${preflight.branchId} FOR UPDATE`
    const rows = await tx.$queryRaw<{ branch_id: bigint; order_number: string; source: string; status: string; sent_to_kitchen_at: Date | null; responsible_waiter_id: string | null; qr_rejected_at: Date | null; cafe_table_id: bigint }[]>`
      SELECT branch_id, order_number, source, status, sent_to_kitchen_at, responsible_waiter_id, qr_rejected_at, cafe_table_id FROM orders WHERE id = ${orderId} FOR UPDATE`
    const row = rows[0]
    if (!row || !staffCanAccessBranch(session, row.branch_id)) throw new OrderError('Order not found', 404)
    if (row.source !== 'qr') throw new OrderError('Only QR orders can be approved', 403)
    if (row.responsible_waiter_id && row.responsible_waiter_id !== session.id) throw new OrderError('Only the responsible waiter may approve this QR order', 403)
    if (row.cafe_table_id !== preflight.cafeTableId) throw new OrderError('تغيرت الطاولة؛ حدّث الصفحة', 409)
    if (row.qr_rejected_at || row.status !== 'pending') throw new OrderError('QR order is no longer approvable', 409)
    if (row.sent_to_kitchen_at) return { id: orderIdRaw, approved: true, idempotent: true }

    // Idempotency check inside the transaction.
    if (idempotencyKey) {
      const prior = await tx.financialOperation.findUnique({ where: { branchId_actorId_operationType_idempotencyKey: { branchId: row.branch_id, actorId: session.id, operationType: 'qr_order_approve', idempotencyKey } } })
      if (prior) return prior.result as unknown as { id: string; approved: boolean; idempotent: boolean; merged?: boolean }
    }

    const now = new Date()
    let merged = false

    // Check if the table already has an open dine-in order (excluding this pending QR order).
    const existingOrder = await tx.order.findFirst({
      where: {
        branchId: row.branch_id,
        cafeTableId: row.cafe_table_id,
        ...activeTableOrderWhere,
        id: { not: orderId },
      },
      select: { id: true, orderNumber: true, status: true, paymentStatus: true, responsibleWaiterId: true, sentToKitchenAt: true },
    })

    if (existingOrder) {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${existingOrder.id} FOR UPDATE`
      const currentTarget = await tx.order.findUnique({ where: { id: existingOrder.id }, select: { status: true, paymentStatus: true } })
      if (!currentTarget || currentTarget.paymentStatus === 'paid' || ['cancelled', 'pending'].includes(currentTarget.status)) throw new OrderError('تغير طلب الطاولة؛ أعد المراجعة', 409)
      if (existingOrder.responsibleWaiterId !== session.id) throw new OrderError('اعتماد الإضافات لنادل الطلب المسؤول فقط', 403)
      // Append QR items to the existing open order.
      const qrItems = await tx.orderItem.findMany({
        where: { orderId, isVoided: false },
        select: { productId: true, productVariantId: true, productName: true, unitPrice: true, quantity: true, notes: true, productVariantSnapshot: true, optionsSnapshot: true },
      })

      if (qrItems.length > 0) {
        const createdItemIds: bigint[] = []
        let totalAddedCents = 0n

        for (const item of qrItems) {
          const product = await tx.product.findUnique({
            where: { id: item.productId },
            select: { id: true, name: true, price: true, variants: { where: { isActive: true, isAvailable: true, archivedAt: null }, select: { id: true, price: true, combinationKey: true, values: { select: { value: { select: { label: true, attribute: { select: { sortOrder: true } } } } } } } } },
          })
          if (!product) throw new OrderError('منتج غير متوفر', 400)
          const variant = item.productVariantId ? product.variants.find((v) => v.id === item.productVariantId) : null
          if (item.productVariantId && !variant) throw new OrderError('المتغير غير متوفر', 400)
          if (!item.productVariantId && product.variants.length) throw new OrderError('اختر متغير المنتج', 400)

          const unitPriceCents = variant ? BigInt(Math.round(Number(variant.price) * 100)) : BigInt(Math.round(Number(product.price) * 100))
          const lineCents = unitPriceCents * BigInt(item.quantity)
          totalAddedCents += lineCents

          const created = await tx.orderItem.create({
            data: {
              orderId: existingOrder.id,
              productId: item.productId,
              productVariantId: variant?.id ?? null,
              productName: product.name,
              unitPrice: centsText(unitPriceCents),
              quantity: item.quantity,
              lineTotal: centsText(lineCents),
              ...(variant ? { productVariantSnapshot: { combinationKey: variant.combinationKey, values: variant.values.map((v) => v.value.label) } } : {}),
              optionsSnapshot: item.optionsSnapshot ?? { version: 1, groups: [] },
              options: item.optionsSnapshot && typeof item.optionsSnapshot === 'object' && !Array.isArray(item.optionsSnapshot) && 'groups' in item.optionsSnapshot && Array.isArray((item.optionsSnapshot as { groups: unknown[] }).groups)
                ? { create: (item.optionsSnapshot as { groups: Array<{ groupId: string; optionId: string; groupName: string; optionLabel: string; priceAdjustment: string }> }).groups.map((g) => ({ productOptionId: BigInt(g.groupId), optionValueId: BigInt(g.optionId), optionName: g.groupName, valueLabel: g.optionLabel, priceAdjustment: g.priceAdjustment })) }
                : undefined,
              notes: item.notes ?? null,
            },
            select: { id: true },
          })
          createdItemIds.push(created.id)
          if (existingOrder.sentToKitchenAt) await reserveOrderItemInventory(tx, existingOrder.id, created.id)
        }

        // Revert to preparing if existing order was ready — new items need kitchen work
        if (existingOrder.sentToKitchenAt && ['ready', 'served'].includes(currentTarget.status)) {
          await tx.order.update({ where: { id: existingOrder.id }, data: { status: 'preparing', readyAt: null } })
          await tx.orderStatusHistory.create({ data: { orderId: existingOrder.id, fromStatus: currentTarget.status, toStatus: 'preparing', changedById: session.id, note: 'تم إضافة أصناف من طلب QR إلى طلب جاهز — عادت الحالة إلى قيد التحضير' } })
        }

        // Recalculate existing order totals
        const orderRow = await tx.order.findUnique({ where: { id: existingOrder.id }, select: { discountType: true, discountValue: true, taxRate: true } })
        const kind = invoiceDiscountKind(orderRow?.discountType ?? null)
        const result = await recalculateOpenOrderInvoice(tx, existingOrder.id, kind, invoiceDiscountValue(kind, orderRow?.discountValue ?? 0), orderRow?.taxRate ?? 0)
        const { calculated, tax, total } = result
        await tx.order.update({
          where: { id: existingOrder.id },
          data: {
            itemsSubtotal: centsText(calculated.subtotalCents),
            itemDiscountAmount: centsText(calculated.itemDiscountCents),
            discountEligibleBase: centsText(calculated.eligibleBaseCents),
            discountAmount: centsText(calculated.itemDiscountCents + calculated.invoiceDiscountCents),
            taxAmount: centsText(tax),
            total: centsText(total),
          },
        })

        await tx.auditLog.create({
          data: {
            userId: session.id,
            branchId: row.branch_id,
            action: 'waiter.qr_approve_append',
            entityType: 'order',
            entityId: existingOrder.id,
            newValues: { mergedFromQrOrder: orderId.toString(), qrOrderNumber: row.order_number, itemsAppended: qrItems.length },
          },
        })
        if (existingOrder.sentToKitchenAt) await notifyRole(tx, ROLE.KITCHEN, row.branch_id, {
          type: 'order.created',
          title: `إضافة أصناف QR إلى الطلب ${existingOrder.orderNumber}`,
          body: 'تمت إضافة أصناف طلب QR معتمد إلى طلب مفتوح موجود',
          orderId: existingOrder.id,
        })
        merged = true
      }

      // Cancel the pending QR order (its items are now in the existing order).
      await tx.order.update({ where: { id: orderId }, data: { status: 'cancelled', cancelledAt: now, cancelReason: 'أصناف QR مدمجة في طلب طاولة مفتوح', qrApprovedAt: now, qrDecisionById: session.id } })
      await tx.orderStatusHistory.create({ data: { orderId, fromStatus: 'pending', toStatus: 'cancelled', changedById: session.id, note: 'تم دمج أصناف QR في طلب الطاولة المفتوح وإلغاء طلب QR المعلق' } })
    } else {
      // No existing open order — transition pending → new and dispatch to kitchen.
      try { await reserveOrderInventory(tx, orderId) } catch (error) { if (error instanceof StockError) throw new OrderError(error.message, error.status); throw error }
      await tx.order.update({ where: { id: orderId }, data: { status: 'new', sentToKitchenAt: now, qrApprovedAt: now, qrDecisionById: session.id } })
      await tx.orderStatusHistory.create({ data: { orderId, fromStatus: 'pending', toStatus: 'new', changedById: session.id, note: 'تم اعتماد طلب QR وإرساله للمطبخ' } })
      await notifyRole(tx, ROLE.KITCHEN, row.branch_id, { type: 'order.sent_to_kitchen', title: `طلب QR معتمد للمطبخ: ${row.order_number}`, orderId })
    }

    await tx.auditLog.create({ data: { userId: session.id, branchId: row.branch_id, action: 'waiter.qr_approve', entityType: 'order', entityId: orderId, newValues: { merged } } })

    const result = { id: orderIdRaw, approved: true, idempotent: false, merged }
    if (idempotencyKey) {
      await tx.financialOperation.create({ data: { branchId: row.branch_id, actorId: session.id, operationType: 'qr_order_approve', idempotencyKey, fingerprint: '', result } })
    }
    return result
  })
}

export async function rejectQrOrder(session: StaffSession, orderIdRaw: string, input: unknown) {
  requireWaiter(session)
  if (!idSchema.safeParse(orderIdRaw).success) throw new OrderError('Order not found', 404)
  const parsed = rejectSchema.safeParse(input); if (!parsed.success) throw new OrderError('A rejection reason is required', 400)
  const orderId = BigInt(orderIdRaw)
  const preflight = await prisma.order.findUnique({ where: { id: orderId }, select: { branchId: true } }); if (!preflight) throw new OrderError('Order not found', 404)
  await requireOperationalShift(session, preflight.branchId)
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ branch_id: bigint; source: string; status: string; sent_to_kitchen_at: Date | null; responsible_waiter_id: string | null }[]>`SELECT branch_id, source, status, sent_to_kitchen_at, responsible_waiter_id FROM orders WHERE id = ${orderId} FOR UPDATE`
    const row = rows[0]
    if (!row || !staffCanAccessBranch(session, row.branch_id)) throw new OrderError('Order not found', 404)
    if (row.source !== 'qr' || row.responsible_waiter_id !== session.id) throw new OrderError('Only the responsible waiter may reject this QR order', 403)
    if (row.status !== 'pending' || row.sent_to_kitchen_at) throw new OrderError('Dispatched QR orders cannot be rejected', 409)
    const now = new Date()
    await tx.order.update({ where: { id: orderId }, data: { status: 'cancelled', cancelledAt: now, cancelReason: parsed.data.reason, qrRejectedAt: now, qrDecisionById: session.id } })
    await tx.orderStatusHistory.create({ data: { orderId, fromStatus: 'new', toStatus: 'cancelled', changedById: session.id, note: parsed.data.reason } })
    await tx.auditLog.create({ data: { userId: session.id, branchId: row.branch_id, action: 'waiter.qr_reject', entityType: 'order', entityId: orderId, newValues: { reason: parsed.data.reason } } })
    return { id: orderIdRaw, rejected: true }
  })
}

export async function reassignOrderResponsibility(session: StaffSession, orderIdRaw: string, input: unknown) {
  const cashier = session.role === ROLE.CASHIER
  if (!cashier && session.role !== ROLE.MANAGER) throw new OrderError('غير مصرح بتغيير الويتر', 403)
  if (!idSchema.safeParse(orderIdRaw).success) throw new OrderError('Order not found', 404)
  const parsed = reassignSchema.safeParse(input); if (!parsed.success) throw new OrderError('Invalid reassignment', 400)
  const orderId = BigInt(orderIdRaw); const preflight = await prisma.order.findUnique({ where: { id: orderId }, select: { branchId: true } }); if (!preflight) throw new OrderError('Order not found', 404)
  const inputData = parsed.data
  if (!cashier && !inputData.reason) throw new OrderError('سبب التغيير مطلوب', 400)
  const actor = await requireOperationalShift(session, preflight.branchId)
  const target = await getOpenShift(inputData.waiterId, preflight.branchId)
  if (!target || !actor) throw new OrderError('لا توجد وردية مفتوحة', 409)
  return prisma.$transaction(async (tx) => {
    for (const observed of [actor, target].sort((a,b) => a.id < b.id ? -1 : 1)) {
      const current = await lockAndReadShift(tx, observed.id)
      if (!current || current.status !== 'open' || current.branchId !== preflight.branchId || current.cashierId !== observed.cashierId)
        throw new OrderError('تغيرت الوردية، يرجى التحديث', 409)
    }
    if (cashier) await lockCashierAccount(tx, session, preflight.branchId)
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${inputData.waiterId}::uuid FOR SHARE`
    const rows = await tx.$queryRaw<{ branch_id: bigint; status: string; payment_status: string; responsible_waiter_id: string | null; updated_at: Date }[]>`SELECT branch_id, status, payment_status, responsible_waiter_id, updated_at FROM orders WHERE id = ${orderId} FOR UPDATE`
    const row = rows[0]; if (!row || !staffCanAccessBranch(session, row.branch_id)) throw new OrderError('Order not found', 404)
    if (row.branch_id !== preflight.branchId || row.responsible_waiter_id === inputData.waiterId ||
        (cashier && (inputData.previousWaiterId !== row.responsible_waiter_id || inputData.expectedUpdatedAt !== row.updated_at.toISOString())))
      throw new OrderError('تغير الطلب أو تم اختيار نفس الويتر، يرجى التحديث', 409)
    if (cashier) {
      await requireUnpaidOrder(tx, orderId, row.payment_status)
      const profile = await tx.employeeProfile.findUnique({ where: { userId: inputData.waiterId }, select: { employmentStatus: true, archivedAt: true } })
      if (profile && (profile.employmentStatus !== 'active' || profile.archivedAt)) throw new OrderError('حساب الويتر غير متاح', 409)
    }
    if (!isOrderStatus(row.status) || row.status === 'cancelled' || (!cashier && row.status === 'served') || row.payment_status === 'paid') throw new OrderError('Terminal or paid orders cannot be reassigned', 409)
    await eligibleWaiter(tx, parsed.data.waiterId, row.branch_id)
    await tx.order.update({ where: { id: orderId }, data: { responsibleWaiterId: parsed.data.waiterId } })
    if (!cashier) await tx.orderResponsibilityHistory.create({ data: { orderId, branchId: row.branch_id, assignedToId: parsed.data.waiterId, assignedById: session.id, source: 'manager_reassign', reason: inputData.reason! } })
    await notifyUser(tx, parsed.data.waiterId, { type: 'order.created', title: 'تم إسناد طلب إليك', orderId })
    await tx.auditLog.create({ data: { userId: session.id, branchId: row.branch_id, action: cashier ? 'cashier.order_reassign' : 'manager.order_reassign', entityType: 'order', entityId: orderId, newValues: { previousWaiterId: row.responsible_waiter_id, waiterId: inputData.waiterId, reason: inputData.reason ?? null, shiftId: actor.id.toString(), status: row.status } } })
    return { id: orderIdRaw, responsibleWaiterId: parsed.data.waiterId }
  })
}

export async function transferOrderTable(session: StaffSession, orderIdRaw: string, input: unknown) {
  // Physical table identity is immutable for waiter operations. Responsibility
  // handovers use their separate existing approval workflow.
  if (!hasAtLeast(session.role, ROLE.MANAGER)) throw new OrderError('لا يمكن للنادل تغيير طاولة طلب قائم', 403)
  if (!idSchema.safeParse(orderIdRaw).success) throw new OrderError('Order not found', 404)
  const parsed = transferSchema.safeParse(input); if (!parsed.success) throw new OrderError('Invalid table transfer', 400)
  const orderId = BigInt(orderIdRaw); const destinationId = BigInt(parsed.data.tableId)
  const preflight = await prisma.order.findUnique({ where: { id: orderId }, select: { branchId: true, cafeTableId: true } }); if (!preflight) throw new OrderError('Order not found', 404)
  await requireOperationalShift(session, preflight.branchId)
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM cafe_tables WHERE branch_id = ${preflight.branchId} AND id IN (${preflight.cafeTableId}, ${destinationId}) ORDER BY id FOR UPDATE`
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('table-transfer:' || ${preflight.branchId.toString()} || ':' || ${destinationId.toString()}))`
    const rows = await tx.$queryRaw<{ branch_id: bigint; cafe_table_id: bigint; status: string; payment_status: string; responsible_waiter_id: string | null }[]>`SELECT branch_id, cafe_table_id, status, payment_status, responsible_waiter_id FROM orders WHERE id = ${orderId} FOR UPDATE`
    const order = rows[0]; if (!order || !staffCanAccessBranch(session, order.branch_id)) throw new OrderError('Order not found', 404)
    if (order.cafe_table_id !== preflight.cafeTableId) throw new OrderError('تغيرت الطاولة؛ حدّث الصفحة', 409)
    if (order.cafe_table_id === destinationId) throw new OrderError('Order is already assigned to this table', 409)
    if (!isTransferEligible(order.status, order.payment_status)) throw new OrderError('Only unpaid active orders may be transferred', 409)
    if (!hasAtLeast(session.role, ROLE.MANAGER) && order.responsible_waiter_id !== session.id) throw new OrderError('Only the responsible waiter may transfer this order', 403)
    const destination = await tx.cafeTable.findFirst({ where: { id: destinationId, branchId: order.branch_id, isActive: true, deletedAt: null }, select: { id: true } })
    if (!destination) throw new OrderError('Destination table is unavailable', 422)
    const occupied = await tx.order.findFirst({ where: { branchId: order.branch_id, cafeTableId: destinationId, id: { not: orderId }, ...activeTableOrderWhere }, select: { id: true } })
    if (occupied) throw new OrderError('Destination table already has an active order', 409)
    await tx.order.update({ where: { id: orderId }, data: { cafeTableId: destinationId } })
    await tx.orderTableTransfer.create({ data: { orderId, branchId: order.branch_id, fromTableId: order.cafe_table_id, toTableId: destinationId, transferredById: session.id, reason: parsed.data.reason } })
    await tx.auditLog.create({ data: { userId: session.id, branchId: order.branch_id, action: 'waiter.order_table_transfer', entityType: 'order', entityId: orderId, newValues: { fromTableId: order.cafe_table_id.toString(), toTableId: destinationId.toString(), reason: parsed.data.reason } } })
    return { id: orderIdRaw, tableId: destinationId.toString() }
  })
}

export async function requestWaiterResponsibilityHandover(session: StaffSession, input: unknown) {
  requireWaiter(session); const parsed = handoverSchema.safeParse(input); if (!parsed.success) throw new OrderError('Invalid handover request', 400)
  if (session.branchId === null) throw new OrderError('Branch required', 403)
  const branchId = BigInt(session.branchId); const shift = await requireOperationalShift(session, branchId)
  if (!shift) throw new OrderError('An open shift is required', 409)
  return prisma.$transaction(async (tx) => {
    await eligibleWaiter(tx, parsed.data.recipientWaiterId, branchId)
    const outstanding = await tx.order.count({ where: { branchId, responsibleWaiterId: session.id, status: { in: ['new', 'preparing', 'ready'] } } })
    if (outstanding === 0) return { requested: false, outstanding: 0, message: 'No outstanding responsibilities; the shift can close now.' }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('waiter-handover:' || ${shift.id.toString()}))`
    const pending = await tx.waiterShiftHandover.findFirst({ where: { senderShiftId: shift.id, status: 'pending' }, select: { id: true } })
    if (pending) throw new OrderError('A responsibility handover is already pending', 409)
    const handover = await tx.waiterShiftHandover.create({ data: { branchId, senderShiftId: shift.id, requestedById: session.id, recipientWaiterId: parsed.data.recipientWaiterId, notes: parsed.data.notes || null } })
    await notifyUser(tx, parsed.data.recipientWaiterId, { type: 'order.created', title: 'يوجد تسليم مسؤوليات بانتظار قبولك' })
    return { requested: true, id: handover.id.toString(), outstanding }
  })
}

export async function acceptWaiterResponsibilityHandover(session: StaffSession, handoverIdRaw: string) {
  requireWaiter(session); if (!idSchema.safeParse(handoverIdRaw).success) throw new OrderError('Handover not found', 404)
  const handoverId = BigInt(handoverIdRaw)
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ branch_id: bigint; sender_shift_id: bigint; requested_by: string; recipient_waiter_id: string; status: string }[]>`SELECT branch_id, sender_shift_id, requested_by, recipient_waiter_id, status FROM waiter_shift_handovers WHERE id = ${handoverId} FOR UPDATE`
    const row = rows[0]; if (!row || row.recipient_waiter_id !== session.id || !staffCanAccessBranch(session, row.branch_id)) throw new OrderError('Handover not found', 404)
    const senderShift = await tx.shift.findUnique({ where: { id: row.sender_shift_id }, select: { id: true, status: true } })
    if (!senderShift || senderShift.status !== 'open') throw new OrderError('The sending shift is no longer open', 409)
    const receivingShift = await tx.shift.findFirst({ where: { cashierId: session.id, branchId: row.branch_id, status: 'open' }, select: { id: true } })
    if (!receivingShift) throw new OrderError('Receiving waiter must have an open shift', 409)
    if (row.status !== 'pending') throw new OrderError('Handover is no longer pending', 409)
    await eligibleWaiter(tx, session.id, row.branch_id)
    const orders = await tx.order.findMany({ where: { branchId: row.branch_id, responsibleWaiterId: row.requested_by, status: { in: ['new', 'preparing', 'ready'] } }, select: { id: true } })
    for (const order of orders) {
      const moved = await tx.order.updateMany({ where: { id: order.id, responsibleWaiterId: row.requested_by, status: { in: ['new','preparing','ready'] }, paymentStatus: 'unpaid' }, data: { responsibleWaiterId: session.id } })
      if (!moved.count) throw new OrderError('تغيرت مسؤولية الطلب، يرجى التحديث', 409)
      await tx.orderResponsibilityHistory.create({ data: { orderId: order.id, branchId: row.branch_id, assignedToId: session.id, assignedById: session.id, source: 'shift_handover', reason: `Accepted handover ${handoverId.toString()}` } })
    }
    await tx.waiterShiftHandover.update({ where: { id: handoverId }, data: { status: 'accepted', acceptedAt: new Date() } })
    await tx.auditLog.create({ data: { userId: session.id, branchId: row.branch_id, action: 'waiter.handover_accept', entityType: 'waiter_shift_handover', entityId: handoverId, newValues: { transferredOrders: orders.length, senderShiftId: row.sender_shift_id.toString() } } })
    return { id: handoverIdRaw, accepted: true, transferredOrders: orders.length }
  })
}

/** Recipient may decline before any responsibility is moved; the immutable audit log records why. */
export async function rejectWaiterResponsibilityHandover(session: StaffSession, handoverIdRaw: string, input: unknown) {
  requireWaiter(session)
  if (!idSchema.safeParse(handoverIdRaw).success) throw new OrderError('Handover not found', 404)
  const parsed = rejectSchema.safeParse(input)
  if (!parsed.success) throw new OrderError('A rejection reason is required', 400)
  const handoverId = BigInt(handoverIdRaw)
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ branch_id: bigint; requested_by: string; recipient_waiter_id: string; status: string }[]>`
      SELECT branch_id, requested_by, recipient_waiter_id, status FROM waiter_shift_handovers WHERE id = ${handoverId} FOR UPDATE`
    const row = rows[0]
    if (!row || row.recipient_waiter_id !== session.id || !staffCanAccessBranch(session, row.branch_id)) throw new OrderError('Handover not found', 404)
    await requireOperationalShift(session, row.branch_id)
    if (row.status !== 'pending') throw new OrderError('Handover is no longer pending', 409)
    await tx.waiterShiftHandover.update({ where: { id: handoverId }, data: { status: 'cancelled' } })
    await tx.auditLog.create({ data: { userId: session.id, branchId: row.branch_id, action: 'waiter.handover_reject', entityType: 'waiter_shift_handover', entityId: handoverId, newValues: { reason: parsed.data.reason } } })
    await notifyUser(tx, row.requested_by, { type: 'order.created', title: 'تم رفض طلب تسليم المسؤوليات' })
    return { id: handoverIdRaw, rejected: true }
  })
}
/**
 * Waiter requests to transfer a table they currently manage to another eligible
 * waiter. The original waiter retains responsibility until the recipient
 * accepts. One pending transfer per (table, sender) is allowed.
 */
export async function requestTableTransfer(session: StaffSession, input: unknown) {
  requireWaiter(session)
  const parsed = tableTransferRequestSchema.safeParse(input)
  if (!parsed.success) throw new OrderError('Invalid table transfer request', 400)
  if (session.branchId === null) throw new OrderError('Branch required', 403)
  const branchId = BigInt(session.branchId)
  const shift = await requireOperationalShift(session, branchId)
  if (!shift) throw new OrderError('An open shift is required', 409)

  const { tableId: tableIdRaw, recipientWaiterId, notes } = parsed.data
  const tableId = BigInt(tableIdRaw)

  return prisma.$transaction(async (tx) => {
    const table = await tx.cafeTable.findFirst({
      where: { id: tableId, branchId, isActive: true, deletedAt: null },
      select: { id: true, number: true },
    })
    if (!table) throw new OrderError('Table not found in this branch', 404)

    const managedOrder = await tx.order.findFirst({
      where: {
        cafeTableId: tableId,
        branchId,
        responsibleWaiterId: session.id,
        status: { in: ['new', 'preparing', 'ready'] },
      },
      select: { id: true },
    })
    if (!managedOrder) {
      throw new OrderError('You do not manage any active orders on this table', 403)
    }

    await eligibleWaiter(tx, recipientWaiterId, branchId)
    if (recipientWaiterId === session.id) {
      throw new OrderError('Cannot transfer a table to yourself', 400)
    }

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('waiter-table-transfer:' || ${tableId.toString()}))`

    const existing = await tx.waiterTableTransfer.findFirst({
      where: { tableId, branchId, status: 'pending', senderWaiterId: session.id },
      select: { id: true },
    })
    if (existing) {
      throw new OrderError('A pending transfer for this table already exists', 409)
    }

    const transfer = await tx.waiterTableTransfer.create({
      data: {
        branchId,
        tableId,
        senderWaiterId: session.id,
        recipientWaiterId,
        status: 'pending',
        notes: notes ?? null,
      },
    })

    const sender = await tx.user.findUnique({ where: { id: session.id }, select: { name: true } })
    await notifyUser(tx, recipientWaiterId, {
      type: 'order.created',
      title: 'طلب نقل مسؤولية طاولة',
      body: `${sender?.name ?? 'ويتر'} يريد تسليم مسؤولية الطاولة ${table.number} إليك. افتح مساحة الويتر لقبول الطلب أو رفضه.`,
    })

    return {
      requested: true,
      id: transfer.id.toString(),
      tableId: table.id.toString(),
      tableNumber: table.number,
      recipientWaiterId,
    }
  })
}
/**
 * Recipient accepts a pending table transfer. One atomic server-side operation:
 * validates both waiters and shifts, validates current table ownership, transfers
 * responsibility for the table and all eligible active orders, records history
 * and audit entries, and notifies all relevant views.
 */
export async function acceptTableTransfer(session: StaffSession, transferIdRaw: string) {
  requireWaiter(session)
  if (!idSchema.safeParse(transferIdRaw).success) throw new OrderError('Transfer not found', 404)
  const transferId = BigInt(transferIdRaw)

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{
      branch_id: bigint; table_id: bigint; sender_waiter_id: string;
      recipient_waiter_id: string; status: string; table_number: string;
    }[]>`
      SELECT wt.branch_id, wt.table_id, wt.sender_waiter_id, wt.recipient_waiter_id,
             wt.status, ct.number AS table_number
      FROM waiter_table_transfers wt
      JOIN cafe_tables ct ON ct.id = wt.table_id
      WHERE wt.id = ${transferId} FOR UPDATE
    `
    const row = rows[0]
    if (!row || row.recipient_waiter_id !== session.id) throw new OrderError('Transfer not found', 404)
    if (!staffCanAccessBranch(session, row.branch_id)) throw new OrderError('Forbidden', 403)

    const receivingShift = await tx.shift.findFirst({
      where: { cashierId: session.id, branchId: row.branch_id, status: 'open' },
      select: { id: true },
    })
    if (!receivingShift) throw new OrderError('Receiving waiter must have an open shift', 409)

    const senderShift = await tx.shift.findFirst({
      where: { cashierId: row.sender_waiter_id, branchId: row.branch_id, status: 'open' },
      select: { id: true },
    })
    if (!senderShift) throw new OrderError('Sender shift is no longer open', 409)

    if (row.status !== 'pending') throw new OrderError('Transfer is no longer pending', 409)

    await eligibleWaiter(tx, session.id, row.branch_id)

    const managedOrder = await tx.order.findFirst({
      where: {
        cafeTableId: row.table_id,
        branchId: row.branch_id,
        responsibleWaiterId: row.sender_waiter_id,
        status: { in: ['new', 'preparing', 'ready'] },
      },
      select: { id: true },
    })
    if (!managedOrder) {
      throw new OrderError('Sender no longer manages active orders on this table', 409)
    }

    const orders = await tx.order.findMany({
      where: {
        cafeTableId: row.table_id,
        branchId: row.branch_id,
        responsibleWaiterId: row.sender_waiter_id,
        status: { in: ['new', 'preparing', 'ready'] },
        paymentStatus: 'unpaid',
      },
      select: { id: true },
    })

    for (const order of orders) {
      const moved = await tx.order.updateMany({
        where: { id: order.id, cafeTableId: row.table_id, responsibleWaiterId: row.sender_waiter_id, status: { in: ['new','preparing','ready'] }, paymentStatus:'unpaid' },
        data: { responsibleWaiterId: session.id },
      })
      if (!moved.count) throw new OrderError('تغيرت مسؤولية الطلب، يرجى التحديث', 409)
      await tx.orderResponsibilityHistory.create({
        data: {
          orderId: order.id,
          branchId: row.branch_id,
          assignedToId: session.id,
          assignedById: row.sender_waiter_id,
          source: 'table_transfer',
          reason: 'Table responsibility transferred to recipient waiter',
        },
      })
    }

    await tx.waiterTableTransfer.update({
      where: { id: transferId },
      data: { status: 'accepted', acceptedAt: new Date() },
    })

    await tx.auditLog.create({
      data: {
        userId: session.id,
        branchId: row.branch_id,
        action: 'waiter.table_transfer_accept',
        entityType: 'waiter_table_transfer',
        entityId: transferId,
        newValues: {
          tableId: row.table_id.toString(),
          tableNumber: row.table_number,
          transferredOrders: orders.length,
          senderWaiterId: row.sender_waiter_id,
          recipientWaiterId: session.id,
        },
      },
    })

    await notifyUser(tx, row.sender_waiter_id, {
      type: 'order.created',
      title: 'تم قبول نقل مسؤولية الطاولة',
      body: `تم نقل مسؤولية الطاولة ${row.table_number} و${orders.length} طلب نشط إلى النادل المستلم.`,
    })

    await notifyRole(tx, ROLE.KITCHEN, row.branch_id, {
      type: 'order.created',
      title: '\u062a\u063a\u064a\u064a\u0631 \u0645\u0633\u0626\u0648\u0644\u064a\u0629 \u0627\u0644\u0637\u0627\u0648\u0644\u0627\u062a',
      body: '\u062a\u0645 \u0646\u0642\u0644 \u0645\u0633\u0626\u0648\u0644\u064a\u0629 \u0637\u0627\u0648\u0644\u0629 \u0625\u0644\u0649 \u0648\u064a\u062a\u0631 \u0622\u062e\u0631',
    })

    return {
      accepted: true,
      id: transferId.toString(),
      tableId: row.table_id.toString(),
      tableNumber: row.table_number,
      transferredOrders: orders.length,
    }
  })
}
/**
 * Recipient rejects a pending table transfer. Responsibility stays with the
 * original waiter. Records the rejection and notifies the sender.
 */
export async function rejectTableTransfer(session: StaffSession, transferIdRaw: string, input: unknown) {
  requireWaiter(session)
  if (!idSchema.safeParse(transferIdRaw).success) throw new OrderError('Transfer not found', 404)
  const parsed = rejectSchema.safeParse(input)
  if (!parsed.success) throw new OrderError('A rejection reason is required', 400)
  const transferId = BigInt(transferIdRaw)

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{
      branch_id: bigint; sender_waiter_id: string; recipient_waiter_id: string; status: string;
    }[]>`
      SELECT branch_id, sender_waiter_id, recipient_waiter_id, status
      FROM waiter_table_transfers WHERE id = ${transferId} FOR UPDATE
    `
    const row = rows[0]
    if (!row || row.recipient_waiter_id !== session.id) throw new OrderError('Transfer not found', 404)
    if (!staffCanAccessBranch(session, row.branch_id)) throw new OrderError('Forbidden', 403)

    await requireOperationalShift(session, row.branch_id)
    if (row.status !== 'pending') throw new OrderError('Transfer is no longer pending', 409)

    await tx.waiterTableTransfer.update({
      where: { id: transferId },
      data: { status: 'rejected' },
    })

    await tx.auditLog.create({
      data: {
        userId: session.id,
        branchId: row.branch_id,
        action: 'waiter.table_transfer_reject',
        entityType: 'waiter_table_transfer',
        entityId: transferId,
        newValues: { reason: parsed.data.reason },
      },
    })

    await notifyUser(tx, row.sender_waiter_id, {
      type: 'order.created',
      title: '\u062a\u0645 \u0631\u0641\u0636 \u0637\u0644\u0628 \u0646\u0642\u0644 \u0645\u0633\u0626\u0648\u0644\u064a\u0629 \u0627\u0644\u0637\u0627\u0648\u0644\u0629',
      body: '\u0633\u0628\u0628 \u0627\u0644\u0631\u0641\u0636: ' + parsed.data.reason,
    })

    return { id: transferId.toString(), rejected: true }
  })
}

/**
 * Sender cancels a pending table transfer they initiated. Only the sender may
 * cancel, and only while the transfer is still pending.
 */
export async function cancelTableTransfer(session: StaffSession, transferIdRaw: string) {
  requireWaiter(session)
  if (!idSchema.safeParse(transferIdRaw).success) throw new OrderError('Transfer not found', 404)
  const transferId = BigInt(transferIdRaw)

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{
      branch_id: bigint; sender_waiter_id: string; recipient_waiter_id: string; status: string;
    }[]>`
      SELECT branch_id, sender_waiter_id, recipient_waiter_id, status
      FROM waiter_table_transfers WHERE id = ${transferId} FOR UPDATE
    `
    const row = rows[0]
    if (!row || row.sender_waiter_id !== session.id) throw new OrderError('Transfer not found', 403)
    if (!staffCanAccessBranch(session, row.branch_id)) throw new OrderError('Forbidden', 403)

    await requireOperationalShift(session, row.branch_id)
    if (row.status !== 'pending') throw new OrderError('Transfer is no longer pending', 409)

    await tx.waiterTableTransfer.update({
      where: { id: transferId },
      data: { status: 'cancelled' },
    })

    await tx.auditLog.create({
      data: {
        userId: session.id,
        branchId: row.branch_id,
        action: 'waiter.table_transfer_cancel',
        entityType: 'waiter_table_transfer',
        entityId: transferId,
      },
    })

    await notifyUser(tx, row.recipient_waiter_id as string, {
      type: 'order.created',
      title: '\u062a\u0645 \u0625\u0644\u063a\u0627\u0621 \u0637\u0644\u0628 \u0646\u0642\u0644 \u0645\u0633\u0626\u0648\u0644\u064a\u0629 \u0627\u0644\u0637\u0627\u0648\u0644\u0629',
      body: '\u0642\u0627\u0645 \u0627\u0644\u0645\u0631\u0633\u0644 \u0628\u0625\u0644\u063a\u0627\u0621 \u0637\u0644\u0628 \u0646\u0642\u0644 \u0627\u0644\u0645\u0633\u0626\u0648\u0644\u064a\u0629 \u0627\u0644\u0645\u0639\u0644\u0642.',
    })

    return { id: transferId.toString(), cancelled: true }
  })
}

/**
 * List unclaimed QR orders for the waiter's branch.
 * Returns QR orders with no responsible waiter yet, ordered by newest first.
 */
export async function listUnclaimedQrOrders(session: StaffSession) {
  requireWaiter(session)

  const branchId = BigInt(session.branchId as string)
  await requireOperationalShift(session, branchId)

  return prisma.order.findMany({
    where: {
      source: 'qr',
      OR: [{ responsibleWaiterId: null }, { responsibleWaiterId: session.id }],
      branchId,
      status: 'pending',
      isArchived: false,
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      orderNumber: true,
      orderRef: true,
      status: true,
      paymentStatus: true,
      total: true,
      customerName: true,
      customerPhone: true,
      notes: true,
      createdAt: true,
      cafeTable: {
        select: {
          id: true,
          number: true,
          name: true,
        },
      },
    },
  })
}
