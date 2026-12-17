import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from './prisma'
import type { StaffSession } from './session'
import { cairoDateKey } from './owner-invoice-view'
import { financialDayBoundary } from './financial-calendar'
import { resolveOrderItemVariantLabels } from './order-item-variant'

export class ReportError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}
const text = z.string().trim().max(100).default('')
const schema = z
  .object({
    report: z.enum(['paid', 'cancelled', 'discount']),
    format: z.enum(['json', 'xlsx', 'print']).default('json'),
    page: z.coerce.number().int().positive().max(1000000).default(1),
    preset: z.enum(['today', 'yesterday', 'week', 'lastWeek', 'month', 'lastMonth', 'custom']).default('today'),
    from: text,
    to: text,
    number: text,
    table: text,
    cashier: text,
    waiter: text,
    method: text,
    reason: text,
    stage: z.enum(['', 'pending', 'new', 'preparing', 'ready', 'served']).default(''),
    prepared: z.enum(['', 'yes', 'no', 'served']).default(''),
    discount: z.enum(['', 'yes', 'no']).default(''),
    refund: z.enum(['', 'none', 'partial', 'full']).default(''),
  })
  .strict()
type Filters = z.infer<typeof schema>
export function authorizeInvoiceReport(session: StaffSession, kind: string) {
  if (session.role === 'owner') return
  if (session.role !== 'cashier' || !session.branchId || !['paid', 'cancelled'].includes(kind))
    throw new ReportError('غير مصرح بعرض التقرير', 403)
}
async function verifyReportAccount(tx: Prisma.TransactionClient, session: StaffSession) {
  const account = await tx.user.findFirst({
    where: {
      id: session.id,
      role: { slug: session.role },
      isActive: true,
      deletedAt: null,
      ...(session.role === 'owner' ? {} : { branchId: BigInt(session.branchId!) }),
      OR: [{ employeeProfile: null }, { employeeProfile: { employmentStatus: 'active', archivedAt: null } }],
    },
    select: { id: true },
  })
  if (!account) throw new ReportError('الحساب غير متاح', 403)
}
export function reportRange(preset: Filters['preset'], from = '', to = '', now = new Date()) {
  const today = new Date(cairoDateKey(now) + 'T00:00:00Z')
  const day = (offset: number) => new Date(today.getTime() + offset * 86400000).toISOString().slice(0, 10)
  const month = (offset: number, date: number) =>
    new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, date)).toISOString().slice(0, 10)
  const saturday = -(today.getUTCDay() + 1) % 7
  const ranges = {
    today: [day(0), day(0)],
    yesterday: [day(-1), day(-1)],
    week: [day(saturday), day(saturday + 6)],
    lastWeek: [day(saturday - 7), day(saturday - 1)],
    month: [month(0, 1), month(1, 0)],
    lastMonth: [month(-1, 1), month(0, 0)],
    custom: [from, to],
  }
  const [first, last] = ranges[preset]
  try {
    if (first > last) throw Error()
    return {
      from: first,
      to: last,
      start: financialDayBoundary(first),
      end: new Date(financialDayBoundary(last, true).getTime() + 1),
    }
  } catch {
    throw new ReportError('اختر فترة زمنية صحيحة.')
  }
}

const D = Prisma.Decimal
const money = (value: Prisma.Decimal) => value.toFixed(2)
const zero = new D(0)
const sum = (values: Prisma.Decimal[]) => values.reduce((a, b) => a.plus(b), zero)
const unknown = 'غير مسجل'
const name = { select: { name: true } } as const
const select = {
  id: true,
  orderNumber: true,
  createdAt: true,
  status: true,
  shiftId: true,
  orderType: true,
  cancelledAt: true,
  cancelReason: true,
  branch: name,
  cafeTable: { select: { number: true } },
  responsibleWaiter: name,
  itemsSubtotal: true,
  itemDiscountAmount: true,
  discountAmount: true,
  discountType: true,
  discountValue: true,
  total: true,
  taxAmount: true,
  items: {
    where: { isVoided: false },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      productName: true,
      productVariantSnapshot: true,
      quantity: true,
      unitPrice: true,
      lineTotal: true,
      discountType: true,
      discountValue: true,
      discountAmount: true,
      preparationStartedAt: true,
      preparedQuantity: true,
      servedQuantity: true,
      wasteEvents: { where: { cause: 'prepared_cancellation' }, select: { id: true, costTotal: true } },
      inventoryTransactions: {
        where: { referenceType: { in: ['order_prepared_cancel', 'order_served'] } },
        select: { id: true },
      },
    },
  },
  payments: {
    where: { status: { in: ['completed', 'refunded'] } },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      amount: true,
      status: true,
      method: true,
      paidBy: name,
      confirmedBy: name,
      confirmedAt: true,
      createdAt: true,
      shiftId: true,
      transactionRef: true,
    },
  },
  refunds: { select: { paymentId: true, amount: true, status: true, executedAt: true, method: true } },
  statusHistory: {
    where: { toStatus: 'cancelled' },
    orderBy: { id: 'desc' },
    take: 1,
    select: { fromStatus: true, changedBy: name },
  },
  responsibilityHistory: {
    orderBy: { id: 'asc' },
    select: { assignedBy: name, assignedTo: name, createdAt: true, source: true },
  },
} satisfies Prisma.OrderSelect

async function loadRows(tx: Prisma.TransactionClient, ids: bigint[], owner: boolean) {
  const orders = await tx.order.findMany({ where: { id: { in: ids } }, select })
  const logs = await tx.auditLog.findMany({
    where: {
      entityType: 'order',
      entityId: { in: ids },
      action: { in: ['invoice.edit', 'cashier.order_reassign', 'order.cancel', 'pos.order_create'] },
    },
    select: { entityId: true, action: true, newValues: true, user: name, createdAt: true },
    orderBy: { id: 'desc' },
  })
  const historyNames = new Map<string, string>()
  if (owner) {
    const ids = new Set<string>()
    for (const e of logs.filter((e) => e.action === 'cashier.order_reassign')) {
      const values = e.newValues as Record<string, unknown> | null
      for (const id of [values?.waiterId, values?.previousWaiterId])
        if (typeof id === 'string' && z.string().uuid().safeParse(id).success) ids.add(id)
    }
    if (ids.size)
      for (const u of await tx.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } }))
        historyNames.set(u.id, u.name)
  }
  const eventMap = new Map<bigint, typeof logs>()
  for (const log of logs)
    if (log.entityId !== null) {
      const list = eventMap.get(log.entityId) ?? []
      list.push(log)
      eventMap.set(log.entityId, list)
    }
  const byId = new Map(orders.map((o) => [o.id, o]))
  return ids.map((id) => {
    const o = byId.get(id)!
    const events = (eventMap.get(id) ?? []).map((l) => ({
      ...l,
      data: l.newValues as Record<string, unknown> | null,
    }))
    const cancelled = o.status === 'cancelled'
    const original = sum(o.payments.map((p) => p.amount))
    const payments = o.payments
      .map((p) => {
        const at = p.confirmedAt ?? p.createdAt
        const reversed =
          p.status === 'refunded'
            ? p.amount
            : sum(o.refunds.filter((r) => r.paymentId === p.id && r.status === 'COMPLETED').map((r) => r.amount))
        return {
          amount: money(p.amount),
          method: p.method,
          at: at.toISOString(),
          cashier: p.confirmedBy?.name ?? p.paidBy?.name ?? unknown,
          shift: p.shiftId?.toString() ?? unknown,
          reference: owner ? p.transactionRef : null,
          refund: money(reversed),
        }
      })
      .sort((a, b) => b.at.localeCompare(a.at))
    const refund = sum(payments.map((p) => new D(p.refund)))
    const known =
      o.itemsSubtotal.minus(o.discountAmount).plus(o.taxAmount).eq(o.total) &&
      o.discountAmount.gte(o.itemDiscountAmount)
    const discounts = [] as {
      scope: string
      type: string
      value: string
      amount: string
      employee: string
      at: string | null
      reason: string
    }[]
    function addDiscount(
      lineId: bigint | null,
      scope: string,
      type: string | null,
      value: Prisma.Decimal,
      amount: Prisma.Decimal,
    ) {
      if (!known || !amount.gt(0)) return
      const edit = events.find(
        (e) =>
          e.action === 'invoice.edit' &&
          e.data?.discountChanged !== false &&
          (lineId
            ? e.data?.action === 'line_discount' && (!e.data.orderItemId || e.data.orderItemId === String(lineId))
            : e.data?.action === 'financials'),
      )
      // Older edits may have changed notes alone. Do not infer an employee from the collector.
      const source = edit
        ? edit.data?.discountChanged === true
          ? edit
          : undefined
        : events.find((e) => e.action === 'pos.order_create')
      discounts.push({
        scope,
        type: type === 'percentage' ? 'نسبة' : type === 'amount' ? 'مبلغ' : unknown,
        value: type ? value.toString() : unknown,
        amount: money(amount),
        employee: source?.user?.name ?? unknown,
        at: source?.createdAt.toISOString() ?? null,
        reason: unknown,
      })
    }
    addDiscount(null, 'الفاتورة', o.discountType, o.discountValue, o.discountAmount.minus(o.itemDiscountAmount))
    const itemBreakdownKnown = sum(o.items.map((i) => i.discountAmount)).eq(o.itemDiscountAmount)
    if (!itemBreakdownKnown && known && o.itemDiscountAmount.gt(0))
      discounts.push({
        scope: 'الأصناف',
        type: unknown,
        value: unknown,
        amount: money(o.itemDiscountAmount),
        employee: unknown,
        at: null,
        reason: unknown,
      })
    const items = o.items.map((i) => {
      if (itemBreakdownKnown) addDiscount(i.id, i.productName, i.discountType, i.discountValue, i.discountAmount)
      return {
        name: i.productName,
        variant: resolveOrderItemVariantLabels(i.productVariantSnapshot, []).join(' · '),
        quantity: i.quantity,
        unit: money(i.unitPrice),
        gross: money(i.unitPrice.times(i.quantity)),
        discount: itemBreakdownKnown ? money(i.discountAmount) : null,
        net: money(i.lineTotal),
      }
    })
    const stage = o.statusHistory[0]?.fromStatus ?? unknown
    const served = stage === 'served' || o.items.some((i) => i.servedQuantity > 0)
    const started =
      served ||
      ['preparing', 'ready'].includes(stage) ||
      o.items.some((i) => i.preparationStartedAt || i.preparedQuantity)
    // The same cause is used for earlier quantity reductions. Only count events
    // explicitly linked to the final cancellation in its atomic audit record.
    const linked = events.find((e) => e.action === 'order.cancel')?.data?.cancellationWasteIds
    const idsAtCancellation = new Set(Array.isArray(linked) ? linked : [])
    const waste = o.items.flatMap((i) => i.wasteEvents).filter((w) => idsAtCancellation.has(String(w.id)))
    const incomplete = o.items.some(
      (i) =>
        (i.preparationStartedAt || i.preparedQuantity) &&
        (i.preparedQuantity || i.quantity) > i.servedQuantity &&
        !i.wasteEvents.some((w) => idsAtCancellation.has(String(w.id))),
    )
    const at = cancelled ? o.cancelledAt?.toISOString() : payments[0]?.at
    return {
      id: String(id),
      number: o.orderNumber,
      branch: o.branch.name,
      table: o.orderType === 'takeaway' ? 'تيك أواي' : o.cafeTable.number,
      created: o.createdAt.toISOString(),
      at: at ?? null,
      day: at ? cairoDateKey(at) : unknown,
      shift: o.shiftId?.toString() ?? unknown,
      status: cancelled ? 'ملغاة' : payments.length && original.gte(o.total) ? 'مدفوعة' : 'مفتوحة',
      cashier: (cancelled ? o.statusHistory[0]?.changedBy?.name : payments[0]?.cashier) ?? unknown,
      waiter: o.responsibleWaiter?.name ?? unknown,
      gross: money(o.itemsSubtotal),
      itemDiscount: known ? money(o.itemDiscountAmount) : null,
      invoiceDiscount: known ? money(o.discountAmount.minus(o.itemDiscountAmount)) : null,
      discount: known ? money(o.discountAmount) : null,
      net: known ? money(o.itemsSubtotal.minus(o.discountAmount)) : null,
      tax: money(o.taxAmount),
      total: money(o.total),
      paid: money(original),
      outstanding: money(D.max(0, o.total.minus(original))),
      refund: money(refund),
      collected: money(original.minus(refund)),
      refundStatus: refund.isZero() ? 'بدون استرداد' : refund.gte(original) ? 'كامل' : 'جزئي',
      items,
      discounts,
      payments,
      refunds: o.refunds.map((r) => ({
        amount: money(r.amount),
        method: r.method,
        at: r.executedAt?.toISOString(),
        status: r.status,
      })),
      stage,
      reason: o.cancelReason ?? unknown,
      progress: served
        ? 'بعد التقديم'
        : started
          ? 'بعد بدء التحضير'
          : stage === unknown
            ? 'غير مسجل'
            : 'قبل التحضير',
      waste:
        incomplete || waste.length !== idsAtCancellation.size || (!waste.length && (started || stage === unknown))
          ? null
          : money(sum(waste.map((w) => w.costTotal))),
      references: owner
        ? o.items.flatMap((i) => [
            ...i.inventoryTransactions.map((t) => 'حركة ' + t.id),
            ...i.wasteEvents.map((w) => 'هالك ' + w.id),
          ])
        : [],
      history: owner
        ? [
            ...o.responsibilityHistory.map((h) => ({
              at: h.createdAt.toISOString(),
              text: h.assignedBy.name + ' ← ' + (h.assignedTo?.name ?? unknown),
            })),
            ...events
              .filter((e) => e.action === 'cashier.order_reassign')
              .map((e) => ({
                at: e.createdAt.toISOString(),
                text:
                  (e.user?.name ?? unknown) +
                  ' · ' +
                  (historyNames.get(String(e.data?.previousWaiterId)) ?? unknown) +
                  ' ← ' +
                  (historyNames.get(String(e.data?.waiterId)) ?? unknown),
              })),
          ].sort((a, b) => a.at.localeCompare(b.at))
        : [],
    }
  })
}
export type ReportRow = Awaited<ReturnType<typeof loadRows>>[number]

export async function reportDetail(session: StaffSession, id: string) {
  authorizeInvoiceReport(session, 'paid')
  if (!/^\d{1,18}$/.test(id)) throw new ReportError('رقم غير صالح')
  return prisma.$transaction(
    async (tx) => {
      await verifyReportAccount(tx, session)
      const order = await tx.order.findFirst({
        where: {
          id: BigInt(id),
          ...(session.role === 'owner'
            ? {}
            : {
                branchId: BigInt(session.branchId!),
                OR: [{ status: 'cancelled' }, { paymentStatus: { in: ['paid', 'refunded'] } }],
              }),
        },
        select: { id: true },
      })
      if (!order) throw new ReportError('الفاتورة غير متاحة', 404)
      return (await loadRows(tx, [order.id], session.role === 'owner'))[0]
    },
    { isolationLevel: 'RepeatableRead' },
  )
}

const average = (value: Prisma.Decimal, count: number) => (count ? money(value.div(count)) : '0.00')
const ratio = (value: Prisma.Decimal, gross: Prisma.Decimal) =>
  gross.gt(0) ? money(value.times(100).div(gross)) : '0.00'
export function aggregateInvoices(cancelled: boolean) {
  let count = 0,
    discounted = 0,
    missing = 0,
    missingCost = 0,
    unallocated = 0
  let retained = zero,
    gross = zero,
    discount = zero,
    total = zero,
    tax = zero,
    paid = zero,
    refund = zero,
    cash = zero,
    max = zero,
    waste = zero
  const groups = new Map<
    string,
    {
      group: string
      key: string
      count: number
      gross: Prisma.Decimal
      amount: Prisma.Decimal
      total: Prisma.Decimal
      refund: Prisma.Decimal
      incomplete: boolean
      waste: Prisma.Decimal | null
    }
  >()
  const highest: ReportRow[] = []
  function add(row: ReportRow) {
    count++
    gross = gross.plus(row.gross)
    total = total.plus(row.total)
    tax = tax.plus(row.tax)
    paid = paid.plus(row.paid)
    refund = refund.plus(row.refund)
    if (row.waste === null) missingCost++
    else waste = waste.plus(row.waste)
    if (row.discount === null) missing++
    const amount = new D(row.discount ?? 0)
    discount = discount.plus(amount)
    if (amount.gt(0)) {
      discounted++
      if (row.refundStatus === 'بدون استرداد') retained = retained.plus(amount)
      else if (row.refundStatus === 'جزئي') unallocated++
      max = D.max(max, amount)
      highest.push(row)
      highest.sort((a, b) => new D(b.discount!).cmp(a.discount!))
      if (highest.length > 10) highest.pop()
    }
    function group(label: string, key: string, value = amount, reversed = row.refund) {
      const id = JSON.stringify([label, key])
      const g = groups.get(id) ?? {
        group: label,
        key,
        count: 0,
        gross: zero,
        amount: zero,
        total: zero,
        refund: zero,
        incomplete: false,
        waste: zero,
      }
      if (label !== 'الدفع' && row.discount === null) g.incomplete = true
      if (cancelled) g.waste = row.waste === null ? null : g.waste?.plus(row.waste) ?? null
      g.count++
      g.gross = g.gross.plus(row.gross)
      g.total = g.total.plus(row.total)
      g.amount = g.amount.plus(value)
      g.refund = g.refund.plus(reversed)
      groups.set(id, g)
    }
    group('التاريخ', row.day)
    if (cancelled) {
      group('سبب الإلغاء', row.reason)
      group('المرحلة', row.stage)
      group('المنفذ', row.cashier)
      group('الويتر', row.waiter)
      group('التقدم', row.progress)
    } else {
      for (const p of row.payments) {
        if (p.method === 'cash') cash = cash.plus(p.amount)
        group('الدفع', p.method, new D(p.amount), p.refund)
      }
      const staff = new Map<string, Prisma.Decimal>()
      for (const d of row.discounts) {
        staff.set(d.employee, (staff.get(d.employee) ?? zero).plus(d.amount))
        group('نوع الخصم', (d.scope === 'الفاتورة' ? 'فاتورة' : 'صنف') + ' · ' + d.type, new D(d.amount))
        group('سبب الخصم', d.reason, new D(d.amount))
      }
      for (const [key, value] of staff) group('من طبق الخصم', key, value)
    }
  }
  function finish() {
    const result = Array.from(groups.values(), (g) => ({
      group: g.group,
      key: g.key,
      count: g.count,
      gross: money(g.gross),
      amount: g.incomplete ? null : money(g.amount),
      total: money(g.total),
      net: g.incomplete || g.group !== 'التاريخ' ? null : money(g.gross.minus(g.amount)),
      collected: g.group === 'الدفع' ? money(g.amount.minus(g.refund)) : null,
      waste: cancelled && g.waste !== null ? money(g.waste) : null,
      average: g.incomplete ? null : average(g.amount, g.count),
      percent: g.incomplete ? null : ratio(g.amount, g.gross),
      refund: money(g.refund),
    }))
    const summary: Record<string, string | number | null> = cancelled
      ? {
          'عدد الفواتير الملغية': count,
          'القيمة قبل الخصم': money(gross),
          'الخصومات قبل الإلغاء': money(discount),
          'القيمة بعد الخصم شاملة الضريبة': money(total),
          'متوسط الفاتورة الملغية': average(total, count),
          'تكلفة الهالك': missingCost ? null : money(waste),
          'فواتير بتكلفة غير مكتملة': missingCost,
        }
      : {
          'عدد الفواتير المدفوعة': count,
          'إجمالي المبيعات قبل الخصم': money(gross),
          'إجمالي الخصومات المطبقة': money(discount),
          'صافي المبيعات بعد الخصم': missing ? null : money(gross.minus(discount)),
          'نسبة الخصومات إلى المبيعات %': missing ? null : ratio(discount, gross),
          'فواتير بخصم': discounted,
          'متوسط الخصم للفواتير المخفضة': average(discount, discounted),
          'أعلى خصم': money(max),
          'متوسط الفاتورة': average(total, count),
          الضريبة: money(tax),
          'إجمالي الفواتير': money(total),
          'مرتجعات هذه الفواتير حتى الآن': money(refund),
          'صافي المبيعات بعد المرتجعات شامل الضريبة': money(total.minus(refund)),
          'المدفوعات النقدية': money(cash),
          'المدفوعات الإلكترونية': money(paid.minus(cash)),
          'صافي المبالغ المحصلة': money(paid.minus(refund)),
        }
    if (!cancelled) {
      summary['خصومات الفواتير دون استرداد'] = money(retained)
      if (unallocated) summary['فواتير بخصم واسترداد جزئي دون توزيع موثوق'] = unallocated
    }
    if (missing) {
      summary[cancelled ? 'الخصومات قبل الإلغاء' : 'إجمالي الخصومات المطبقة'] = null
      summary['مجموع الخصومات الموثقة فقط'] = money(discount)
      if (!cancelled) {
        summary['أعلى خصم'] = null
        summary['خصومات الفواتير دون استرداد'] = null
      }
    }
    if (missing) summary['فواتير مستبعدة من حساب الخصم لعدم اكتمال البيانات'] = missing
    if (cancelled)
      for (const key of ['قبل التحضير', 'بعد بدء التحضير', 'بعد التقديم', 'غير مسجل'])
        summary[key] = result.find((g) => g.group === 'التقدم' && g.key === key)?.count ?? 0
    return { count, summary, analysis: result, highest }
  }
  return { add, finish }
}

export const pageSize = 25
export async function invoiceReport(session: StaffSession, params: URLSearchParams) {
  const parsed = schema.safeParse(Object.fromEntries(params))
  if (!parsed.success) throw new ReportError('مرشحات التقرير غير صالحة')
  const f = parsed.data
  authorizeInvoiceReport(session, f.report)
  const range = reportRange(f.preset, f.from, f.to)
  const owner = session.role === 'owner'
  const cancelled = f.report === 'cancelled'
  const scope = owner ? Prisma.sql`TRUE` : Prisma.sql`o.branch_id=${BigInt(session.branchId!)}`
  const sql = Prisma.sql
  const basis = cancelled ? sql`o.cancelled_at` : sql`p.at`
  const filters = [
    scope,
    sql`${basis} >= ${range.start} AND ${basis} < ${range.end}`,
    cancelled
      ? sql`o.status='cancelled'`
      : sql`o.status <> 'cancelled' AND o.payment_status IN ('paid','refunded') AND p.paid >= o.total`,
  ]
  if (f.number) filters.push(sql`(strpos(lower(o.order_number),lower(${f.number}))>0 OR o.id::text=${f.number})`)
  if (f.table)
    filters.push(sql`EXISTS (SELECT 1 FROM cafe_tables t WHERE t.id=o.cafe_table_id AND t.number=${f.table})`)
  if (f.waiter)
    filters.push(
      sql`EXISTS (SELECT 1 FROM users u WHERE u.id=o.responsible_waiter_id AND strpos(lower(u.name),lower(${f.waiter}))>0)`,
    )
  if (f.discount)
    filters.push(
      sql`o.items_subtotal-o.discount_amount+o.tax_amount=o.total AND o.discount_amount>=o.item_discount_amount AND (o.discount_amount>0)=${f.discount === 'yes'}`,
    )
  if (cancelled) {
    if (f.reason) filters.push(sql`strpos(lower(o.cancel_reason),lower(${f.reason}))>0`)
    if (f.stage) filters.push(sql`h.from_status=${f.stage}`)
    if (f.cashier)
      filters.push(
        sql`EXISTS (SELECT 1 FROM users u WHERE u.id=h.changed_by AND strpos(lower(u.name),lower(${f.cashier}))>0)`,
      )
    if (f.prepared) {
      const served = sql`(coalesce(h.from_status='served',false) OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND NOT i.is_voided AND i.served_quantity>0))`
      const started = sql`(${served} OR coalesce(h.from_status IN ('preparing','ready'),false) OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND NOT i.is_voided AND (i.preparation_started_at IS NOT NULL OR i.prepared_quantity>0)))`
      filters.push(
        f.prepared === 'served'
          ? served
          : f.prepared === 'yes'
            ? started
            : sql`h.from_status IS NOT NULL AND NOT ${started}`,
      )
    }
  } else {
    if (f.cashier)
      filters.push(
        sql`EXISTS (SELECT 1 FROM payments x JOIN users u ON u.id=coalesce(x.confirmed_by_id,x.paid_by) WHERE x.order_id=o.id AND x.status IN ('completed','refunded') AND strpos(lower(u.name),lower(${f.cashier}))>0)`,
      )
    if (f.method) filters.push(sql`${f.method}=ANY(p.methods)`)
    if (f.refund)
      filters.push(
        f.refund === 'none'
          ? sql`p.refunded=0`
          : f.refund === 'full'
            ? sql`p.refunded>=p.paid`
            : sql`p.refunded>0 AND p.refunded<p.paid`,
      )
  }
  const join = cancelled
    ? sql`LEFT JOIN LATERAL (SELECT from_status,changed_by FROM order_status_history WHERE order_id=o.id AND to_status='cancelled' ORDER BY id DESC LIMIT 1) h ON true`
    : sql`JOIN LATERAL (SELECT max(coalesce(x.confirmed_at,x.created_at)) at, sum(x.amount) paid,array_agg(x.method) methods,
      sum(CASE WHEN x.status='refunded' THEN x.amount ELSE coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.payment_id=x.id AND r.status='COMPLETED'),0) END) refunded
      FROM payments x WHERE x.order_id=o.id AND x.status IN ('completed','refunded')) p ON true`
  return prisma.$transaction(
    async (tx) => {
      await verifyReportAccount(tx, session)
      const aggregate = aggregateInvoices(cancelled)
      const rows: ReportRow[] = []
      let index = 0,
        lines = 0
      const start = (f.page - 1) * pageSize
      const exporting = f.format !== 'json'
      const matches = await tx.$queryRaw<{ id: bigint }[]>(sql`SELECT o.id FROM orders o ${join}
      WHERE ${Prisma.join(filters, ' AND ')} ORDER BY ${basis} DESC,o.id DESC LIMIT ${exporting ? 2001 : 50001}`)
      if (matches.length > (exporting ? 2000 : 50000))
        throw new ReportError('التقرير كبير. قسّم الفترة إلى فترات أقصر أو استخدم مرشحات إضافية.', 413)
      for (let offset = 0; offset < matches.length; offset += 150) {
        const batch = await loadRows(
          tx,
          matches.slice(offset, offset + 150).map((m) => m.id),
          owner,
        )
        for (const row of batch) {
          aggregate.add(row)
          if (exporting || (index >= start && index < start + pageSize)) rows.push(row)
          index++
          lines += row.items.length
          if (exporting && lines > 15000)
            throw new ReportError('تجاوز التقرير ١٥٠٠٠ صنف. قسّم الفترة للتصدير.', 413)
        }
      }
      const result = aggregate.finish()
      if (f.report === 'discount') {
        const [other] = await tx.$queryRaw<{ amount: Prisma.Decimal; incomplete: bigint }[]>`
        SELECT coalesce(sum(discount_amount) FILTER (WHERE reconciles),0) amount,
          count(*) FILTER (WHERE NOT reconciles) incomplete
        FROM (SELECT discount_amount,items_subtotal-discount_amount+tax_amount=total AND discount_amount>=item_discount_amount AS reconciles
          FROM orders WHERE status='cancelled' AND cancelled_at >= ${range.start} AND cancelled_at < ${range.end}) c`
        result.summary['خصومات الملغى لكل الفترة خارج المبيعات'] = other.incomplete ? null : money(other.amount)
        if (other.incomplete) result.summary['ملغاة بخصم غير متاح'] = Number(other.incomplete)
        const posted = await tx.refund.aggregate({
          where: { status: 'COMPLETED', executedAt: { gte: range.start, lt: range.end } },
          _sum: { amount: true },
        })
        result.summary['المرتجعات المنفذة لكل الفترة بصرف النظر عن تاريخ الدفع'] = money(posted._sum.amount ?? zero)
      }
      return {
        ...result,
        rows,
        page: f.page,
        pageSize,
        from: range.from,
        to: range.to,
        by: session.name,
        generated: new Date().toISOString(),
        title: cancelled ? 'الفواتير الملغية' : f.report === 'paid' ? 'الفواتير المدفوعة' : 'تحليل الخصومات',
        basis: cancelled ? 'تاريخ الإلغاء' : 'تاريخ اكتمال الدفع',
        filters: f,
      }
    },
    { isolationLevel: 'RepeatableRead', timeout: 45000 },
  )
}
export type InvoiceReport = Awaited<ReturnType<typeof invoiceReport>>
