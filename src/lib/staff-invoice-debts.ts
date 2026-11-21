import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { ROLE } from '@/lib/authz'
import type { InvoiceDebtInfo } from '@/lib/owner-invoice-view'
import { prisma } from '@/lib/prisma'
import type { StaffSession } from '@/lib/session'

export class InvoiceDebtError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

const debtSelect = {
  orderId: true, debtorId: true, amount: true, paidAtAssignment: true, assignedAt: true, reason: true,
  debtor: { select: { name: true } },
} satisfies Prisma.InvoiceDebtSelect

function serializeDebt(debt: Prisma.InvoiceDebtGetPayload<{ select: typeof debtSelect }>): InvoiceDebtInfo {
  return {
    debtorId: debt.debtorId,
    debtorName: debt.debtor.name,
    amount: debt.amount.toFixed(2),
    paidAtAssignment: debt.paidAtAssignment.toFixed(2),
    assignedAt: debt.assignedAt.toISOString(),
    reason: debt.reason,
  }
}

function requireOwner(session: StaffSession) {
  if (session.role !== ROLE.OWNER) throw new InvoiceDebtError('تحميل الفواتير ومراجعة المديونيات متاحان للمالك فقط.', 403)
}

export async function getOwnerInvoiceDebts(session: StaffSession) {
  requireOwner(session)
  const [debts, users] = await Promise.all([
    prisma.invoiceDebt.findMany({ select: debtSelect }),
    prisma.user.findMany({
      where: { isActive: true, deletedAt: null, OR: [{ branchId: { not: null } }, { role: { slug: ROLE.OWNER } }] },
      select: { id: true, name: true, branchId: true, branch: { select: { name: true } }, role: { select: { slug: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
  ])
  return {
    debts: Object.fromEntries(debts.map(debt => [debt.orderId.toString(), serializeDebt(debt)])),
    people: users.map(user => ({
      id: user.id, name: user.name, branchId: user.branchId?.toString() ?? null,
      branch: user.branch?.name ?? null, isOwner: user.role.slug === ROLE.OWNER,
    })),
  }
}

const assignmentSchema = z.object({
  debtorId: z.string().uuid(),
  reason: z.string().trim().min(3).max(255),
  expectedAmount: z.string().regex(/^\d{1,8}\.\d{2}$/),
}).strict()

export async function assignInvoiceDebt(session: StaffSession, rawOrderId: string, input: unknown): Promise<InvoiceDebtInfo> {
  requireOwner(session)
  if (!/^[1-9]\d{0,18}$/.test(rawOrderId) || BigInt(rawOrderId) > 9_223_372_036_854_775_807n) {
    throw new InvoiceDebtError('الفاتورة غير موجودة.', 404)
  }
  const parsed = assignmentSchema.safeParse(input)
  if (!parsed.success) throw new InvoiceDebtError('اختر الشخص وأدخل سببًا صالحًا لتحميل الفاتورة.', 400)
  const { debtorId, reason, expectedAmount } = parsed.data
  const orderId = BigInt(rawOrderId)
  const expected = new Prisma.Decimal(expectedAmount)

  return prisma.$transaction(async tx => {
    // Payment and assignment share the invoice row lock.
    const [order] = await tx.$queryRaw<{ branchId: bigint; total: Prisma.Decimal; status: string; isArchived: boolean }[]>`
      SELECT branch_id AS "branchId", total, status, is_archived AS "isArchived" FROM orders WHERE id = ${orderId} FOR UPDATE
    `
    if (!order) throw new InvoiceDebtError('الفاتورة غير موجودة.', 404)
    const prior = await tx.invoiceDebt.findUnique({ where: { orderId }, select: debtSelect })
    if (prior) {
      if (prior.debtorId === debtorId && prior.reason === reason && prior.amount.eq(expected)) return serializeDebt(prior)
      throw new InvoiceDebtError('الفاتورة محمّلة بالفعل. راجع سجل المديونيات.', 409)
    }
    if (order.isArchived || order.status === 'cancelled') throw new InvoiceDebtError('لا يمكن تحميل فاتورة ملغاة أو مؤرشفة.', 409)

    const debtor = await tx.user.findFirst({
      where: { id: debtorId, isActive: true, deletedAt: null, OR: [{ branchId: order.branchId }, { role: { slug: ROLE.OWNER } }] },
      select: { id: true },
    })
    if (!debtor) throw new InvoiceDebtError('اختر موظفًا نشطًا من فرع الفاتورة أو أحد المالكين.', 422)

    const payments = await tx.payment.aggregate({ where: { orderId, status: 'completed' }, _sum: { amount: true } })
    const paid = payments._sum.amount ?? new Prisma.Decimal(0)
    const amount = order.total.minus(paid)
    if (!amount.gt(0)) throw new InvoiceDebtError('الفاتورة مسددة بالكامل.', 409)
    if (!amount.eq(expected)) throw new InvoiceDebtError('المبلغ المتبقي تغيّر. حدّث الفاتورة وراجع المبلغ قبل التحميل.', 409)

    const debt = await tx.invoiceDebt.create({
      data: { orderId, debtorId, reason, amount, paidAtAssignment: paid, assignedById: session.id },
      select: debtSelect,
    })
    await tx.auditLog.create({
      data: { userId: session.id, branchId: order.branchId, action: 'invoice.debt.assign', entityType: 'order', entityId: orderId,
        newValues: { debtorId, amount: amount.toFixed(2), paidAtAssignment: paid.toFixed(2), reason } },
    })
    return serializeDebt(debt)
  })
}
