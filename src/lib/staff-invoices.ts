import { snapshotTaxRate } from '@/lib/invoice-tax'
import { PosError } from '@/lib/staff-pos'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ROLE, hasAtLeast, requiresOperationalShift } from '@/lib/authz'
import { staffCanAccessBranch, type StaffSession } from '@/lib/session'
import { getOpenShift } from '@/lib/staff-shifts'
import type { DiscountKind } from '@/lib/invoice-discounts'
import { createOrderItemVariantSnapshot, orderedVariantLabels, resolveOrderItemVariantLabels } from '@/lib/order-item-variant'
import { recalculateOpenOrderInvoice } from '@/lib/invoice-recalculation'
import { modifierSnapshotLabels } from '@/lib/order-item-options'
import { adjustOrderItem, OrderItemAdjustmentError } from '@/lib/staff-order-item-adjustment'
import { lockAndReadShift } from '@/lib/financial-shift-lock'
import { reserveOrderItemInventory, selectedModifierIds, StockError } from '@/lib/staff-inventory-engine'
import { validateModifierSelections, resolveModifierSelections } from '@/lib/staff-pos-write'
import { notifyRole } from '@/lib/notifications'
import { createHash } from 'node:crypto'

export class InvoiceError extends Error { constructor(message: string, readonly status = 400) { super(message); this.name = 'InvoiceError' } }

export type InvoiceRow = {
  canConfirmService?: boolean
  sentToKitchen?: boolean
  managerCancellation?: boolean; updatedAt?: string; waiterId?: string | null; waiter?: string | null; replacements?: { id: string; name: string }[]
  discountKnown?: boolean
  id: string; number: string; createdAt: string; branch: string; branchId?: string; table: string; creator: string | null; cashier: string | null
  status: string; paymentStatus: string; orderType?: string; notes?: string | null; discountType?: 'percentage' | 'amount' | null; discountValue?: string; subtotal: string; itemDiscount?: string; discountEligibleBase?: string; discount: string; tax: string; total: string; paid: string; remaining: string
  cancelledAt: string | null; cancelReason: string | null; isArchived: boolean
  items: { id: string; productId: string; name: string; quantity: number; unitPrice: string; lineTotal: string; discountType: 'percentage' | 'amount' | null; discountValue: string; discountAmount: string; eligibleForInvoiceDiscount: boolean; variantId: string | null; variantLabel: string | null; notes?: string | null; details?: string[]; updatedAt: string; preparedQuantity?: number; servedQuantity?: number; optionsSnapshot?: unknown }[]
  payments: { id: string; method: string; amount: string; createdAt: string; collector: string | null }[]
}

export const editSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), productId: z.string().regex(/^\d+$/), variantId: z.string().regex(/^\d+$/).optional(), quantity: z.coerce.number().int().min(1).max(99), idempotencyKey: z.string().trim().min(8).max(100), expectedUpdatedAt: z.string().datetime().optional(), modifierSelections: z.array(z.object({ groupId: z.string(), valueIds: z.array(z.string()).min(1) })).optional() }),
  z.object({ action: z.literal('quantity'), orderItemId: z.string().regex(/^\d+$/), quantity: z.coerce.number().int().min(1).max(99), expectedUpdatedAt: z.string().datetime(), idempotencyKey: z.string().trim().min(8).max(100), reason: z.string().trim().min(3).max(255) }),
  z.object({ action: z.literal('item_config'), orderItemId: z.string().regex(/^\d+$/), variantId: z.string().regex(/^\d+$/).nullable().optional(), modifierSelections: z.array(z.object({ groupId: z.string(), valueIds: z.array(z.string()).min(1) })).optional(), expectedUpdatedAt: z.string().datetime(), idempotencyKey: z.string().trim().min(8).max(100), reason: z.string().trim().min(3).max(255) }),
  z.object({ action: z.literal('line_discount'), orderItemId: z.string().regex(/^\d+$/), discountType: z.enum(['percentage', 'amount', 'none']), discountValue: z.union([z.string().trim().min(1).max(32), z.number().finite()]), eligibleForInvoiceDiscount: z.boolean() }),
  z.object({ action: z.literal('financials'), discountType: z.enum(['percentage', 'amount', 'none']), discountValue: z.union([z.string().trim().min(1).max(32), z.number().finite()]), notes: z.string().trim().max(2_000).nullable().optional() }),
])

export function isInvoiceSettled(total: number, paid: number) { return paid >= total - 0.005 }
/** Compatibility helper for non-itemized call sites. Invoice editing itself uses
 * the integer-cent calculator below so discount persistence never uses floats. */
export function recalculateInvoiceTotals(subtotal: number, discountType: string | null, discountValue: number, taxRate: number) {
  const subtotalCents = cents(subtotal)
  let discountCents: bigint
  if (discountType === 'percentage') {
    const pct = percentage(discountValue)
    discountCents = (subtotalCents * pct) / 100n
  } else if (discountType === 'amount') {
    discountCents = cents(discountValue)
    if (discountCents > subtotalCents) discountCents = subtotalCents
  } else {
    discountCents = 0n
  }
  const taxableCents = subtotalCents - discountCents
  const taxRateCents = BigInt(Math.round(taxRate * 100))
  const taxCents = (taxableCents * taxRateCents) / 10000n
  const totalCents = taxableCents + taxCents
  return { discount: centsText(discountCents), tax: centsText(taxCents), total: centsText(totalCents) }
  }
function cents(value: unknown): bigint {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim())
  if (!match) throw new InvoiceError('Invalid monetary value', 422)
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'))
}
function centsText(value: bigint) { return `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}` }
function percentage(value: unknown): bigint {
  const text = String(value).trim()
  const match = /^(\d+)(?:\.0{1,2})?$/.exec(text)
  if (!match) throw new InvoiceError('Percentage discount must be a whole number', 422)
  const result = BigInt(match[1])
  if (result > 100n) throw new InvoiceError('Percentage discount cannot exceed 100', 422)
  return result
}
function discountKind(value: string | null | undefined): DiscountKind { return value === 'percentage' || value === 'amount' ? value : 'none' }
function discountValue(kind: DiscountKind, value: unknown): bigint { return kind === 'none' ? 0n : kind === 'percentage' ? percentage(value) : cents(value) }
export async function getCashierInvoices(session: StaffSession, range: { openOnly?: boolean; from?: Date; to?: Date; branchId?: bigint; orderId?: bigint } = {}): Promise<InvoiceRow[]> {
  if (!hasAtLeast(session.role, ROLE.CASHIER) || (session.role !== ROLE.OWNER && !session.branchId)) throw new InvoiceError('غير مصرح بعرض الفواتير', 403)
  const scope = session.role === ROLE.OWNER ? (range.branchId ? { branchId: range.branchId } : {}) : { branchId: BigInt(session.branchId as string) }
  const createdAt = range.from || range.to ? { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lte: range.to } : {}) } : undefined
  const replacements = session.role === ROLE.CASHIER && session.branchId && (range.openOnly || range.orderId) ? await prisma.user.findMany({
    where: { branchId: BigInt(session.branchId), isActive: true, deletedAt: null, role: { slug: ROLE.WAITER },
      OR: [{ employeeProfile: null }, { employeeProfile: { employmentStatus: 'active', archivedAt: null } }],
      cashierShifts: { some: { status: 'open', branchId: BigInt(session.branchId) } } },
    select: { id: true, name: true }, orderBy: { name: 'asc' },
  }) : undefined
  const orders = await prisma.order.findMany({ where: { ...scope, ...(range.openOnly ? { status: { not: 'cancelled' }, paymentStatus: { in: ['unpaid', 'partial'] } } : {}), ...(range.orderId ? { id: range.orderId } : {}), ...(createdAt ? { createdAt } : {}) }, orderBy: { createdAt: 'desc' }, ...(range.orderId ? { take: 1 } : {}),
      select: { id: true, branchId: true, orderNumber: true, source: true, sentToKitchenAt: true, updatedAt: true, responsibleWaiterId: true, responsibleWaiter: { select: { name: true } }, createdAt: true, cancelledAt: true, cancelReason: true, status: true, paymentStatus: true, orderType: true, notes: true, discountType: true, discountValue: true, itemsSubtotal: true, itemDiscountAmount: true, discountEligibleBase: true, discountAmount: true, taxAmount: true, total: true,
        branch: { select: { name: true } }, cafeTable: { select: { number: true } }, createdBy: { select: { name: true } },
        isArchived: true,
        items: { where: { isVoided: false }, orderBy: { id: 'asc' }, select: { id: true, productId: true, productVariantId: true, productName: true, quantity: true, unitPrice: true, lineTotal: true, discountType: true, discountValue: true, discountAmount: true, eligibleForInvoiceDiscount: true, notes: true, updatedAt: true, preparedQuantity: true, servedQuantity: true, optionsSnapshot: true, productVariantSnapshot: true,
          inventoryTrackedAtDispatch: true,
          product: { select: { inventoryItemId: true, recipes: { where: { isActive: true, deletedAt: null }, select: { id: true } } } },
          productVariant: { select: { inventoryMappings: { take: 1, select: { inventoryItemId: true } }, values: { select: { value: { select: { label: true, attribute: { select: { sortOrder: true } } } } } } } } } },
      payments: { where: { status: 'completed' }, orderBy: { id: 'asc' }, select: { id: true, method: true, amount: true, createdAt: true, paidBy: { select: { name: true } } } },
    },
  })
  const extras = session.role === ROLE.CASHIER ? orders.flatMap(order => order.items.flatMap(line => selectedModifierIds(line.optionsSnapshot))) : []
  const trackedExtras = new Set(extras.length ? (await prisma.modifierInventoryMapping.findMany({
    where: { optionId: { in: [...new Set(extras)] } }, select: { optionId: true },
  })).map(row => row.optionId) : [])
  return orders.map((o) => {
    const paid = o.payments.reduce((sum, p) => sum.plus(p.amount), o.total.minus(o.total))
    return { id: o.id.toString(),
      sentToKitchen: !!o.sentToKitchenAt,
      canConfirmService: session.role === ROLE.CASHIER && o.orderType === 'dine_in' && o.paymentStatus !== 'paid' &&
        o.items.some(line => line.inventoryTrackedAtDispatch ?? Boolean(line.product.inventoryItemId || line.product.recipes.length ||
          line.productVariant?.inventoryMappings.length || selectedModifierIds(line.optionsSnapshot).some(id => trackedExtras.has(id)))) &&
        ((o.source === 'pos' && o.status === 'new' && !o.sentToKitchenAt) || (o.status === 'ready' && !!o.sentToKitchenAt)),
      managerCancellation: session.role === ROLE.MANAGER && ['new','preparing'].includes(o.status) && o.paymentStatus === 'unpaid' && !o.payments.length, updatedAt: o.updatedAt.toISOString(), waiterId: o.responsibleWaiterId, waiter: o.responsibleWaiter?.name, replacements: o.paymentStatus === 'unpaid' && !o.payments.length ? replacements : undefined,
      discountKnown: o.itemsSubtotal.minus(o.discountAmount).plus(o.taxAmount).equals(o.total) && o.discountAmount.gte(o.itemDiscountAmount), number: o.orderNumber, createdAt: o.createdAt.toISOString(), branch: o.branch.name, branchId: o.branchId?.toString(), table: o.orderType === 'takeaway' ? 'تيك أواي' : o.cafeTable.number, creator: o.createdBy?.name ?? null, cashier: o.payments.length > 0 ? o.payments[o.payments.length - 1]?.paidBy?.name ?? null : null, orderType: o.orderType, notes: o.notes, discountType: o.discountType === 'percentage' || o.discountType === 'amount' ? o.discountType : null, discountValue: Number(o.discountValue).toFixed(2),
      status: o.status, paymentStatus: paid.gt(0) && paid.gte(o.total) ? 'paid' : o.paymentStatus, subtotal: Number(o.itemsSubtotal).toFixed(2), itemDiscount: Number(o.itemDiscountAmount).toFixed(2), discountEligibleBase: Number(o.discountEligibleBase).toFixed(2), discount: Number(o.discountAmount).toFixed(2), tax: Number(o.taxAmount).toFixed(2),     total: Number(o.total).toFixed(2), paid: paid.toFixed(2), remaining: paid.gte(o.total) ? '0.00' : o.total.minus(paid).toFixed(2), cancelledAt: o.cancelledAt?.toISOString() ?? null, cancelReason: o.cancelReason ?? null, isArchived: o.isArchived,
      items: o.items.map((i) => {
        const relationLabels = orderedVariantLabels(i.productVariant?.values.map((entry) => entry.value) ?? [])
        const variantLabels = i.productVariantId || i.productVariantSnapshot ? resolveVariantLabels(relationLabels, i.productVariantSnapshot) : []
        const persistedModifierLabels = modifierSnapshotLabels(i.optionsSnapshot)
        const details = persistedModifierLabels.length ? persistedModifierLabels : snapshotLabels(i.optionsSnapshot)
        return { id: i.id.toString(), productId: i.productId.toString(), variantId: i.productVariantId?.toString() ?? null, variantLabel: variantLabels.length ? variantLabels.join(' · ') : null, name: i.productName, quantity: i.quantity, unitPrice: Number(i.unitPrice).toFixed(2), lineTotal: Number(i.lineTotal).toFixed(2), discountType: i.discountType === 'percentage' || i.discountType === 'amount' ? i.discountType : null, discountValue: Number(i.discountValue).toFixed(2), discountAmount: Number(i.discountAmount).toFixed(2), eligibleForInvoiceDiscount: i.eligibleForInvoiceDiscount, notes: i.notes, details, updatedAt: i.updatedAt.toISOString(), preparedQuantity: i.preparedQuantity, servedQuantity: i.servedQuantity, optionsSnapshot: i.optionsSnapshot }
      }),
      payments: o.payments.map((p) => ({ id: p.id.toString(), method: p.method, amount: Number(p.amount).toFixed(2), createdAt: p.createdAt.toISOString(), collector: p.paidBy?.name ?? null })),
    }
  })
}

function snapshotLabels(...snapshots: unknown[]): string[] {
  const labels = new Set<string>()
  const visit = (value: unknown) => {
    if (typeof value === 'string') { const text = value.trim(); if (text) labels.add(text); return }
    if (Array.isArray(value)) { value.forEach(visit); return }
    if (!value || typeof value !== 'object') return
    const record = value as Record<string, unknown>
    for (const key of ['label', 'name', 'value', 'title']) if (typeof record[key] === 'string') labels.add(record[key].trim())
    for (const value of Object.values(record)) if (typeof value !== 'string') visit(value)
  }
  snapshots.forEach(visit)
  return [...labels]
}

/** Immutable stored snapshots first, then live relation labels for legacy rows. */
export function resolveVariantLabels(relationLabels: readonly string[], ...snapshots: unknown[]): string[] {
  for (const snapshot of snapshots) {
    const labels = resolveOrderItemVariantLabels(snapshot, [])
    if (labels.length) return labels
  }
  const legacyLabels = snapshotLabels(...snapshots)
  return legacyLabels.length ? legacyLabels : resolveOrderItemVariantLabels(null, relationLabels)
}

/** Add a catalog item or change an existing line while the invoice is unsettled. */
export async function editOpenInvoice(session: StaffSession, orderIdRaw: string, input: unknown) {
  if (session.role !== ROLE.OWNER && session.role !== ROLE.CASHIER) throw new InvoiceError('غير مصرح — تعديل الفواتير للمالك أو الكاشير فقط', 403)
  if (!/^\d+$/.test(orderIdRaw)) throw new InvoiceError('Invoice not found', 404)
  const parsed = editSchema.safeParse(input)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${String(i.path.join('.'))}: ${i.message}`).join(', ')
    throw new InvoiceError(`Invalid invoice edit: ${issues}`, 400)
  }
  if (parsed.data.action === 'quantity') {
    try {
      return await adjustOrderItem(session, orderIdRaw, parsed.data.orderItemId, {
        action: 'quantity', targetQuantity: parsed.data.quantity, reason: parsed.data.reason,
        expectedUpdatedAt: parsed.data.expectedUpdatedAt, idempotencyKey: parsed.data.idempotencyKey,
      })
    } catch (error) {
      if (error instanceof OrderItemAdjustmentError) throw new InvoiceError(error.message, error.status)
      throw error
    }
  }
  const orderId = BigInt(orderIdRaw)
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { branchId: true } })
  if (!order || !staffCanAccessBranch(session, order.branchId)) throw new InvoiceError('Invoice not found', 404)
  if (requiresOperationalShift(session.role) && !await getOpenShift(session.id, order.branchId)) throw new InvoiceError('An open shift is required', 409)
  return prisma.$transaction(async (tx) => {
    const orderRows = await tx.$queryRaw<{ total: unknown; status: string; discount_type: string | null; discount_value: unknown; tax_rate: unknown; sent_to_kitchen_at: Date | null }[]>`SELECT total, status, discount_type, discount_value, tax_rate, sent_to_kitchen_at FROM orders WHERE id = ${orderId} FOR UPDATE`
    const locked = orderRows[0]
    if (!locked || locked.status === 'cancelled') throw new InvoiceError('Invoice is not editable', 409)
    const existingPaid = await tx.payment.aggregate({ where: { orderId, status: 'completed' }, _sum: { amount: true } })
    if (isInvoiceSettled(Number(locked.total), Number(existingPaid._sum.amount ?? 0))) throw new InvoiceError('A paid invoice cannot be edited', 409)
    let discountChanged = false
    let financials: { discountType: DiscountKind; discountValue: bigint; notes: string | null } | null = null
    if (parsed.data.action === 'add') {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('order-item-adjustment:' || ${orderIdRaw}))`
      const operationType = 'invoice_item_add'
      const fingerprint = createHash('sha256').update(JSON.stringify({ orderId: orderIdRaw, ...parsed.data })).digest('hex')
      const operationKey = { branchId_actorId_operationType_idempotencyKey: { branchId: order.branchId, actorId: session.id, operationType, idempotencyKey: parsed.data.idempotencyKey } }
      const repeated = await tx.financialOperation.findUnique({ where: operationKey })
      if (repeated) {
        if (repeated.fingerprint !== fingerprint) throw new InvoiceError('مفتاح العملية مستخدم لتعديل مختلف', 409)
        return repeated.result
      }
      const product = await tx.product.findFirst({
        where: { id: BigInt(parsed.data.productId!), branchId: order.branchId, isActive: true, isAvailable: true, deletedAt: null },
        select: {
          id: true, name: true, price: true, taxRate: true,
          variants: { where: { isActive: true, isAvailable: true, archivedAt: null }, select: { id: true } },
          optionAssignments: { select: { productOption: { select: { id: true, name: true, isActive: true, isRequired: true, minSelections: true, maxSelections: true, type: true, values: { where: { isActive: true, deletedAt: null }, select: { id: true, value: true, priceAdjustment: true, isActive: true } } } } } }
        },
      })
      if (!product) throw new InvoiceError('Product is unavailable', 422)
      const hasActiveVariants = product.variants.length > 0
      if (hasActiveVariants && !parsed.data.variantId) throw new InvoiceError('هذا المنتج يتطلب اختيار متغير', 422)
      try { validateModifierSelections(product, parsed.data.modifierSelections ?? []) }
      catch (error) { if (error instanceof PosError) throw new InvoiceError(error.message, error.status); throw error }
      const modifiers = resolveModifierSelections(product, parsed.data.modifierSelections ?? [])
      const adjustmentCents = modifiers.reduce((sum, item) => sum + BigInt(Math.round(Number(item.priceAdjustment) * 100)), 0n)
      const optionsSnapshot = { version: 1, taxRate: String(product.taxRate ?? '0'), groups: modifiers.map(item => ({ groupId: item.groupId.toString(), groupName: item.groupName, optionId: item.optionId.toString(), optionLabel: item.optionLabel, priceAdjustment: item.priceAdjustment.toString() })) }
      const optionRows = { create: modifiers.map(item => ({ productOptionId: item.groupId, optionValueId: item.optionId, optionName: item.groupName, valueLabel: item.optionLabel, priceAdjustment: item.priceAdjustment.toString() })) }
      const pricedUnit = (base: unknown) => { const value = cents(base) + adjustmentCents; if (value < 0n) throw new InvoiceError('Invalid price after modifiers', 422); return value }
      let productVariantId: string | null = null
      if (parsed.data.variantId) {
        const variant = await tx.productVariant.findFirst({
          where: { id: BigInt(parsed.data.variantId), productId: product.id, isActive: true, isAvailable: true, archivedAt: null },
          select: {
            id: true,
            price: true,
            combinationKey: true,
            values: { select: { value: { select: { label: true, attribute: { select: { name: true, sortOrder: true } } } } } },
          },
        })
        if (!variant) throw new InvoiceError('Product variant is unavailable', 422)
        productVariantId = variant.id.toString()
        const created = await tx.orderItem.create({ data: { orderId, productId: product.id, productVariantId: BigInt(productVariantId), productVariantSnapshot: createOrderItemVariantSnapshot(variant.combinationKey, variant.values.map((entry: any) => entry.value)), productName: product.name, unitPrice: centsText(pricedUnit(variant.price)), quantity: parsed.data.quantity, lineTotal: centsText(pricedUnit(variant.price) * BigInt(parsed.data.quantity)), optionsSnapshot, options: optionRows } })
        if (locked.sent_to_kitchen_at) {
          try { await reserveOrderItemInventory(tx, orderId, created.id) } catch (error) { if (error instanceof StockError) throw new InvoiceError(error.message, error.status); throw error }
        }
      } else {
        const created = await tx.orderItem.create({ data: { orderId, productId: product.id, productName: product.name, unitPrice: centsText(pricedUnit(product.price)), quantity: parsed.data.quantity, lineTotal: centsText(pricedUnit(product.price) * BigInt(parsed.data.quantity)), optionsSnapshot, options: optionRows } })
        if (locked.sent_to_kitchen_at) {
          try { await reserveOrderItemInventory(tx, orderId, created.id) } catch (error) { if (error instanceof StockError) throw new InvoiceError(error.message, error.status); throw error }
        }
      }
    } else if (parsed.data.action === 'item_config') {
      const d = parsed.data
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('order-item-adjustment:' || ${orderIdRaw}))`
      const operationType = 'invoice_item_config'
      const fingerprint = createHash('sha256').update(JSON.stringify({ orderId: orderIdRaw, action: d.action, orderItemId: d.orderItemId, variantId: d.variantId, modifierSelections: d.modifierSelections, expectedUpdatedAt: d.expectedUpdatedAt, reason: d.reason, idempotencyKey: d.idempotencyKey })).digest('hex')
      const operationKey = { branchId_actorId_operationType_idempotencyKey: { branchId: order.branchId, actorId: session.id, operationType, idempotencyKey: d.idempotencyKey } }
      const repeated = await tx.financialOperation.findUnique({ where: operationKey })
      if (repeated) { if (repeated.fingerprint !== fingerprint) throw new InvoiceError('مفتاح العملية مستخدم لتعديل مختلف', 409); return repeated.result }
      const itemId = BigInt(d.orderItemId)
      await tx.$queryRaw`SELECT id FROM order_items WHERE id = ${itemId} AND order_id = ${orderId} FOR UPDATE`
      const item = await tx.orderItem.findFirst({ where: { id: itemId, orderId, isVoided: false }, select: { id: true, productId: true, productVariantId: true, productName: true, quantity: true, preparedQuantity: true, servedQuantity: true, updatedAt: true, optionsSnapshot: true } })
      if (!item) throw new InvoiceError('صنف الفاتورة غير موجود', 404)
      if (item.updatedAt.toISOString() !== d.expectedUpdatedAt) throw new InvoiceError('تغيّر الصنف؛ حدّث الصفحة قبل التعديل', 409)
      if ((item.servedQuantity ?? 0) > 0 || (item.preparedQuantity ?? 0) > 0) throw new InvoiceError('لا يمكن تعديل المتغير/الإضافات لصنف بدأ تحضيره أو قُدّم. عدّل الكمية أو أزل الصنف حسب الحالة.', 409)
      if (locked.status === 'served') throw new InvoiceError('الطلب مقدّم ولا يمكن تعديل تكوين الأصناف', 409)
      const product = await tx.product.findFirst({ where: { id: item.productId, branchId: order.branchId, isActive: true, deletedAt: null }, select: { id: true, name: true, price: true, taxRate: true, variants: { where: { isActive: true, isAvailable: true, archivedAt: null }, select: { id: true } }, optionAssignments: { select: { productOption: { select: { id: true, name: true, isRequired: true, minSelections: true, maxSelections: true, type: true, isActive: true, values: { where: { isActive: true, deletedAt: null }, select: { id: true, value: true, priceAdjustment: true } } } } } } } })
      if (!product) throw new InvoiceError('المنتج غير متاح', 422)
      const modifierInput = d.modifierSelections ?? []
      if (modifierInput.length || product.optionAssignments.length) {
        const productWithModifiers = { optionAssignments: product.optionAssignments.map((a: any) => ({ productOption: { id: a.productOption.id, name: a.productOption.name, isRequired: a.productOption.isRequired, minSelections: a.productOption.minSelections, maxSelections: a.productOption.maxSelections, type: a.productOption.type, isActive: a.productOption.isActive, values: (a.productOption.values ?? []).map((v: any) => ({ id: v.id, value: v.value, priceAdjustment: v.priceAdjustment })) } })) }
        validateModifierSelections(productWithModifiers as any, modifierInput)
      }
      const groups = new Map<string, any>(product.optionAssignments.map((a: any) => [a.productOption.id.toString(), a.productOption]))
      const groupsOut = modifierInput.flatMap((sel: { groupId: string; valueIds: string[] }) => { const group = groups.get(sel.groupId) as any; if (!group) return [] as any[]; const values = new Map<string, any>((group.values ?? []).map((v: any) => [v.id.toString(), v])); return sel.valueIds.map((id: string) => values.get(id)).filter(Boolean).map((opt: any) => ({ groupId: sel.groupId, groupName: String(group.name ?? ''), optionId: opt.id.toString(), optionLabel: String(opt.value ?? opt.label ?? ''), priceAdjustment: String(opt.priceAdjustment ?? '0.00') })) })
      const priceAdjCents = groupsOut.reduce((sum: bigint, v: any) => sum + BigInt(Math.round(Number(v.priceAdjustment) * 100)), 0n)
      const optionsSnapshot = { version: 1 as const, taxRate: snapshotTaxRate(item.optionsSnapshot, locked.tax_rate), groups: groupsOut.map((g: any) => ({ groupId: g.groupId, groupName: g.groupName, optionId: g.optionId, optionLabel: g.optionLabel, priceAdjustment: g.priceAdjustment })) }
      const optionRows = groupsOut.map((g: any) => ({ productOptionId: BigInt(g.groupId), optionValueId: BigInt(g.optionId), optionName: g.groupName, valueLabel: g.optionLabel, priceAdjustment: g.priceAdjustment }))
      let variantId: bigint | null = item.productVariantId; let productVariantSnapshot: any = undefined; let baseCents = 0n
      if (product.variants.length > 0) {
        const vid = d.variantId ?? item.productVariantId?.toString() ?? null
        if (!vid) throw new InvoiceError('هذا المنتج يتطلب اختيار متغير', 422)
        const variant = await tx.productVariant.findFirst({ where: { id: BigInt(vid), productId: product.id, isActive: true, isAvailable: true, archivedAt: null }, select: { id: true, price: true, combinationKey: true, values: { select: { value: { select: { label: true, attribute: { select: { name: true, sortOrder: true } } } } } } } })
        if (!variant) throw new InvoiceError('المتغير غير متاح', 422)
        variantId = variant.id; baseCents = BigInt(Math.round(Number(variant.price) * 100)); productVariantSnapshot = createOrderItemVariantSnapshot(variant.combinationKey, variant.values.map((entry: any) => entry.value))
      } else {
        if (d.variantId) throw new InvoiceError('هذا المنتج لا يدعم المتغيرات', 422)
        variantId = null; baseCents = BigInt(Math.round(Number(product.price) * 100)); productVariantSnapshot = null
      }
      const unitCents = baseCents + priceAdjCents
      if (unitCents < 0n) throw new InvoiceError('سعر الصنف غير صالح', 422)
      const unitPrice = centsText(unitCents)
      const variantChanged = (item.productVariantId?.toString() ?? null) !== (variantId?.toString() ?? null)
      const beforeOptions = selectedModifierIds(item.optionsSnapshot).sort().join(',')
      const afterOptions = selectedModifierIds(optionsSnapshot).sort().join(',')
      const needsReservation = !!locked.sent_to_kitchen_at && (variantChanged || beforeOptions !== afterOptions)
      if (needsReservation && await tx.inventoryReservation.count({ where: { orderItemId: item.id } })) {
        throw new InvoiceError('الصنف له حجز مخزون. استخدم استبدال الصنف عشان يتحرر الحجز القديم قبل إضافة التكوين الجديد.', 409)
      }
      await tx.orderItemOption.deleteMany({ where: { orderItemId: item.id } })
      await tx.orderItem.update({ where: { id: item.id }, data: { productVariantId: variantId, productVariantSnapshot, unitPrice, lineTotal: centsText(unitCents * BigInt(item.quantity)), optionsSnapshot, ...(optionRows.length ? { options: { create: optionRows } } : {}) } })
      if (needsReservation) {
        try { await reserveOrderItemInventory(tx, orderId, item.id) }
        catch (error) { if (error instanceof StockError) throw new InvoiceError(error.message, error.status); throw error }
      }
      if (locked.status === 'ready') { await tx.order.update({ where: { id: orderId }, data: { status: 'preparing', readyAt: null } }); await tx.orderStatusHistory.create({ data: { orderId, fromStatus: 'ready', toStatus: 'preparing', changedById: session.id, note: 'تعديل متغير/إضافات صنف في طلب جاهز — عاد الطلب لقيد التحضير' } }) }
      await tx.auditLog.create({ data: { userId: session.id, branchId: order.branchId, action: 'order.item_config_adjusted', entityType: 'order_item', entityId: item.id, oldValues: { variantId: item.productVariantId?.toString() ?? null }, newValues: { variantId: variantId?.toString() ?? null, unitPrice, reason: d.reason } } })
      await tx.financialOperation.create({ data: { branchId: order.branchId, actorId: session.id, operationType, idempotencyKey: d.idempotencyKey, fingerprint, result: { orderId: orderIdRaw, orderItemId: d.orderItemId, action: 'item_config' } } })

    } else if (parsed.data.action === 'line_discount') {
      const item = await tx.orderItem.findFirst({ where: { id: BigInt(parsed.data.orderItemId), orderId, isVoided: false }, select: { id: true, discountType: true, discountValue: true } })
      if (!item) throw new InvoiceError('Invoice item not found', 404)
      const kind = parsed.data.discountType
      const value = discountValue(kind, parsed.data.discountValue)
      discountChanged = discountKind(item.discountType) !== kind || discountValue(kind, item.discountValue) !== value
      await tx.orderItem.update({ where: { id: item.id }, data: { discountType: kind === 'none' ? null : kind, discountValue: kind === 'amount' ? centsText(value) : value.toString(), eligibleForInvoiceDiscount: parsed.data.eligibleForInvoiceDiscount } })
    } else {
      const financial = parsed.data as { action: 'financials'; discountType: 'percentage' | 'amount' | 'none'; discountValue: string | number; notes?: string | null }
      const kind = financial.discountType
      financials = { discountType: kind, discountValue: discountValue(kind, financial.discountValue), notes: financial.notes?.trim() || null }
    }
    const invoiceKind = financials?.discountType ?? discountKind(locked.discount_type)
    const invoiceValue = financials?.discountValue ?? discountValue(invoiceKind, locked.discount_value)
    if (financials) discountChanged = discountKind(locked.discount_type) !== invoiceKind || discountValue(invoiceKind, locked.discount_value) !== invoiceValue
    let result
    try {
      result = await recalculateOpenOrderInvoice(tx, orderId, invoiceKind, invoiceValue, locked.tax_rate)
    } catch (error) {
      throw new InvoiceError(error instanceof Error ? error.message : 'Invalid discount', 422)
    }
    const { calculated, tax, total } = result
    const paidCents = BigInt(Math.round(Number(existingPaid._sum.amount ?? 0) * 100))
    if (total < paidCents) throw new InvoiceError('الإجمالي أقل من المحصل؛ يلزم تصحيح مالي مصرح', 409)
    await tx.order.update({ where: { id: orderId }, data: { itemsSubtotal: centsText(calculated.subtotalCents), itemDiscountAmount: centsText(calculated.itemDiscountCents), discountEligibleBase: centsText(calculated.eligibleBaseCents), discountAmount: centsText(calculated.itemDiscountCents + calculated.invoiceDiscountCents), taxAmount: centsText(tax), total: centsText(total), paymentStatus: paidCents > 0n ? (total === paidCents ? 'paid' : 'partial') : 'unpaid', ...(financials ? { discountType: financials.discountType === 'none' ? null : financials.discountType, discountValue: financials.discountType === 'amount' ? centsText(financials.discountValue) : financials.discountValue.toString(), notes: financials.notes } : {}) } })
    await tx.auditLog.create({ data: { userId: session.id, branchId: order.branchId, action: 'invoice.edit', entityType: 'order', entityId: orderId, newValues: { action: parsed.data.action, discountChanged, orderItemId: parsed.data.action === 'line_discount' ? parsed.data.orderItemId : null, subtotal: centsText(calculated.subtotalCents), itemDiscount: centsText(calculated.itemDiscountCents), invoiceDiscount: centsText(calculated.invoiceDiscountCents), total: centsText(total) } } })
    if (parsed.data.action === 'add') {
      // If the order was already marked ready, newly added items need kitchen
      // preparation — revert to preparing so the new lines are not silently
      // skipped. This mirrors the guard in adjustOrderItem (line 187-190).
      if (locked.status === 'ready') {
        await tx.order.update({ where: { id: orderId }, data: { status: 'preparing', readyAt: null } })
        await tx.orderStatusHistory.create({ data: { orderId, fromStatus: 'ready', toStatus: 'preparing', changedById: session.id, note: 'إضافة أصناف جديدة إلى طلب جاهز — عادت الحالة إلى قيد التحضير' } })
      }
      await notifyRole(tx, ROLE.KITCHEN, order.branchId, { type: 'order.created', title: 'إضافة صنف إلى طلب مفتوح', body: 'تمت الإضافة بواسطة الكاشير', orderId })
      const resultValue = { id: orderId.toString(), total: centsText(total) }
      await tx.financialOperation.create({ data: { branchId: order.branchId, actorId: session.id, operationType: 'invoice_item_add', idempotencyKey: parsed.data.idempotencyKey, fingerprint: createHash('sha256').update(JSON.stringify({ orderId: orderIdRaw, ...parsed.data })).digest('hex'), result: resultValue } })
      return resultValue
    }
    return { id: orderId.toString(), total: centsText(total) }
  })
}

export function splitInvoices(invoices: readonly InvoiceRow[]) { return { open: invoices.filter((i) => i.status !== 'cancelled' && Number(i.remaining) > 0), paid: invoices.filter((i) => i.status !== 'cancelled' && Number(i.remaining) <= 0) } }
