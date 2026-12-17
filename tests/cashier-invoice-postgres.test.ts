import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prisma } from '../src/lib/prisma'
import { reassignOrderResponsibility } from '../src/lib/staff-waiter-operations'
import { sendOrderToKitchen, transitionOrderStatus, listMyOrders } from '../src/lib/staff-orders'
import { finalizeOrderPayment } from '../src/lib/staff-payments-write'
import { invoiceReport, reportDetail } from '../src/lib/invoice-report'
import { workbook } from '../src/lib/invoice-report-export'
import { strFromU8, unzipSync } from 'fflate'
import type { StaffSession } from '../src/lib/session'

const url = new URL(process.env.DATABASE_URL || 'http://invalid')
const safe =
  url.hostname === '127.0.0.1' &&
  url.pathname === '/sokoon_invoice_test' &&
  !url.search &&
  process.env.SOKOON_INVOICE_FIXTURES === 'fresh-local-only'
// Keep fixtures in this disposable database for inspection. Never clean unrelated records.
test('cashier order and invoice PostgreSQL contracts', { skip: !safe }, async (t) => {
  const unique = () => randomUUID().replaceAll('-', '').slice(0, 12)
  const code = unique()
  const branch = await prisma.cafeBranch.create({ data: { code, name: 'اختبار ' + code } })
  const branchId = branch.id
  const table = await prisma.cafeTable.create({ data: { branchId, number: '12', publicToken: unique() + '1234' } })
  const category = await prisma.category.create({ data: { branchId, name: code, slug: code } })
  const product = await prisma.product.create({
    data: { branchId, categoryId: category.id, name: 'قهوة', price: 500 },
  })
  async function employee(role: StaffSession['role'], active = true, open = true): Promise<StaffSession> {
    const user = await prisma.user.create({
      data: {
        id: randomUUID(),
        branchId,
        name: role + unique(),
        isActive: active,
        roleId: (await prisma.role.findUniqueOrThrow({ where: { slug: role } })).id,
      },
    })
    if (open)
      await prisma.shift.create({ data: { cashierId: user.id, branchId, status: 'open', openBy: user.name } })
    return { id: user.id, email: null, branchId: String(branchId), name: user.name, role, permissions: [] }
  }
  const cashier = await employee('cashier'),
    other = await employee('cashier'),
    a = await employee('waiter'),
    b = await employee('waiter')
  const closed = await employee('waiter', true, false),
    inactive = await employee('waiter', false)
  const line = { productId: product.id, productName: '=coffee', unitPrice: 500, quantity: 2, lineTotal: 1000 }
  async function create(status: string, assigned = true) {
    return prisma.order.create({
      data: {
        branchId,
        cafeTableId: table.id,
        orderNumber: unique(),
        orderRef: unique() + unique(),
        orderType: 'dine_in',
        responsibleWaiterId: assigned ? a.id : null,
        status,
        paymentStatus: 'unpaid',
        source: 'pos',
        itemsSubtotal: 1000,
        discountAmount: 100,
        discountType: 'percentage',
        discountValue: 10,
        total: 900,
        createdAt: new Date('2024-01-01Z'),
        sentToKitchenAt: ['preparing', 'ready', 'served'].includes(status) ? new Date() : null,
        items: {
          create: {
            ...line,
            servedQuantity: status === 'served' ? 2 : 0,
            preparedQuantity: ['ready', 'served'].includes(status) ? 2 : 0,
            preparationStartedAt: ['preparing', 'ready', 'served'].includes(status) ? new Date() : null,
          },
        },
      },
      include: { items: true },
    })
  }
  function change(o: Awaited<ReturnType<typeof create>>, target = b, actor = cashier) {
    return reassignOrderResponsibility(actor, String(o.id), {
      waiterId: target.id,
      previousWaiterId: o.responsibleWaiterId,
      expectedUpdatedAt: o.updatedAt.toISOString(),
    })
  }
  const cancel = (id: bigint) => transitionOrderStatus(cashier, String(id), 'cancelled', 'طلب العميل الإلغاء')
  for (const status of ['pending', 'new', 'preparing', 'ready', 'served'])
    await t.test(status + ' reassignment, history, immutable totals and cancellation', async () => {
      const o = await create(status)
      await assert.rejects(change(o, a))
      await assert.rejects(change(o, closed))
      await assert.rejects(change(o, inactive))
      await assert.rejects(change(o, b, a))
      await assert.rejects(change(o, b, { ...cashier, branchId: '0' }))
      const results = await Promise.allSettled([change(o), change(o, b, other)])
      assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1, JSON.stringify(results))
      const changed = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { items: true } })
      assert.equal(changed.responsibleWaiterId, b.id)
      assert.deepEqual({ ...changed, responsibleWaiterId: a.id, updatedAt: o.updatedAt }, o)
      assert.equal(await prisma.auditLog.count({ where: { entityId: o.id, action: 'cashier.order_reassign' } }), 1)
      assert.equal(await prisma.notification.count({ where: { orderId: o.id, userId: b.id } }), 1)
      if (status === 'new') {
        await assert.rejects(sendOrderToKitchen(a, String(o.id)))
        assert.ok((await listMyOrders(b)).some((item) => item.id === String(o.id)))
        assert.ok(!(await listMyOrders(a)).some((item) => item.id === String(o.id)))
      }
      if (['ready', 'served'].includes(status))
        await assert.rejects(transitionOrderStatus(b, String(o.id), 'cancelled', 'رفض العميل'))
      await assert.rejects(transitionOrderStatus(cashier, String(o.id), 'cancelled', ' '))
      await assert.rejects(
        transitionOrderStatus(cashier, String(o.id), 'cancelled', 'سبب الإلغاء', o.updatedAt.toISOString()),
      )
      await cancel(o.id)
      await assert.rejects(cancel(o.id))
      await assert.rejects(change({ ...changed, responsibleWaiterId: b.id }, a))
      const detail = await reportDetail(cashier, String(o.id))
      assert.equal(detail.stage, status)
      assert.equal(detail.discount, '100.00')
      assert.equal(detail.total, '900.00')
      assert.equal(await prisma.auditLog.count({ where: { entityId: o.id, action: 'order.cancel' } }), 1)
    })
  await t.test(
    'mixed preparation preserves consumption, releases untouched holds, and wastes remaining prepared units once',
    async () => {
      const o = await create('preparing', false)
      const stock = await prisma.inventoryItem.create({
        data: { branchId, name: code, unit: 'g', currentStock: 9 },
      })
      const inventoryItemId = stock.id
      await prisma.inventoryBatch.create({
        data: {
          branchId,
          inventoryItemId,
          originalQuantity: 10,
          remainingQuantity: 9,
          remainingCostQuantity: 9,
          unitCost: '1.25',
        },
      })
      await prisma.orderItem.update({
        where: { id: o.items[0].id },
        data: { servedQuantity: 1, preparedQuantity: 2 },
      })
      const untouched = await prisma.orderItem.create({ data: { ...line, orderId: o.id } })
      await prisma.inventoryReservation.createMany({
        data: [
          { branchId, inventoryItemId, orderItemId: o.items[0].id, quantity: 2, consumedQuantity: 1 },
          { branchId, inventoryItemId, orderItemId: untouched.id, quantity: 2 },
        ],
      })
      const prior = await prisma.wasteEvent.create({
        data: { branchId, orderItemId: o.items[0].id, quantity: 1, cause: 'prepared_cancellation',
          reason: 'Earlier reduction', costTotal: '7.50', recordedById: cashier.id },
      })
      const races = await Promise.allSettled([cancel(o.id), cancel(o.id)])
      assert.equal(races.filter((x) => x.status === 'fulfilled').length, 1)
      assert.equal(
        (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: inventoryItemId } })).currentStock.toString(),
        '8',
      )
      assert.equal(await prisma.inventoryTransaction.count({ where: { inventoryItemId } }), 1)
      assert.equal(
        (await prisma.inventoryReservation.findFirstOrThrow({ where: { orderItemId: untouched.id } })).status,
        'released',
      )
      assert.equal((await reportDetail(cashier, String(o.id))).waste, '1.25')
      const report = await invoiceReport(cashier, new URLSearchParams('report=cancelled&number=' + o.orderNumber))
      assert.equal(report.summary['تكلفة الهالك'], '1.25')
      assert.equal(report.analysis.find(g => g.group === 'سبب الإلغاء')?.waste, '1.25')
      assert.equal((await prisma.wasteEvent.findUniqueOrThrow({ where: { id: prior.id } })).costTotal.toFixed(2), '7.50')
    },
  )
  await t.test('unassigned cancellation, pending and partial payments and competing checkout', async () => {
    const unassigned = await create('new', false)
    await cancel(unassigned.id)
    for (const status of ['pending', 'processing', 'completed', 'refunded']) {
      const o = await create('ready')
      await prisma.payment.create({
        data: { branchId, orderId: o.id, amount: 1, amountDue: 900, status, method: 'cash' },
      })
      await assert.rejects(cancel(o.id))
      await assert.rejects(change(o))
    }
    const o = await create('served')
    const results = await Promise.allSettled([
      finalizeOrderPayment(other, String(o.id), { method: 'cash', received: 900 }),
      cancel(o.id),
    ])
    assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
    const after = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { payments: true } })
    assert.equal(
      after.status === 'cancelled'
        ? after.payments.length === 0
        : after.paymentStatus === 'paid' && after.payments.length === 1,
      true,
    )
  })
  await t.test('inactive accounts, missing shifts and wrong roles cannot change an unpaid order', async () => {
    const inactiveCashier = await employee('cashier', false)
    const ended = await employee('cashier', true, false)
    const kitchen = await employee('kitchen')
    const o = await create('new')
    const suspended = await employee('waiter')
    await prisma.employeeProfile.create({ data: { userId: suspended.id, branchId, employmentStatus: 'inactive' } })
    await assert.rejects(change(o, suspended), { status: 409 })
    for (const actor of [inactiveCashier, ended, kitchen]) {
      await assert.rejects(change(o, b, actor))
      await assert.rejects(transitionOrderStatus(actor, String(o.id), 'cancelled', 'طلب مكرر'))
    }
    await assert.rejects(invoiceReport(inactiveCashier, new URLSearchParams('report=cancelled')))
    await assert.rejects(invoiceReport(kitchen, new URLSearchParams('report=paid&format=print')))
    assert.ok((await invoiceReport(ended, new URLSearchParams('report=cancelled'))).count > 0)
    await sendOrderToKitchen(cashier, String(o.id))
    const sent = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { items: true } })
    await change(sent)
    await cancel(o.id)
    assert.ok((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).sentToKitchenAt)
  })
  await t.test(
    'payment-date reporting across staff, CSV-safe products, pages, full and partial refunds',
    async () => {
      for (let n = 0; n < 27; n++) {
        const o = await create('served')
        await prisma.order.update({ where: { id: o.id }, data: { paymentStatus: 'paid' } })
        const p = await prisma.payment.create({
          data: {
            orderId: o.id,
            branchId,
            amount: 900,
            amountDue: 900,
            method: 'card',
            status: 'completed',
            paidById: other.id,
          },
        })
        if (n < 2)
          await prisma.refund.create({
            data: {
              paymentId: p.id,
              branchId,
              orderId: o.id,
              amount: n ? 900 : 200,
              method: p.method,
              reason: 'إرجاع',
              status: 'COMPLETED',
              requestedById: other.id,
              idempotencyKey: unique(),
              executedAt: new Date(),
            },
          })
        if (!n) {
          await assert.rejects(cancel(o.id))
          await assert.rejects(change(o))
        }
      }
      const owner = await employee('owner', true, false)
      const analytics = await invoiceReport(
        owner,
        new URLSearchParams('report=discount&cashier=' + other.name + '&method=card'),
      )
      assert.equal(analytics.summary['خصومات الفواتير دون استرداد'], '2500.00')
      assert.equal(analytics.summary['إجمالي الخصومات المطبقة'], '2700.00')
      const query = (extra = '') =>
        invoiceReport(cashier, new URLSearchParams('report=paid&method=card&cashier=' + other.name + extra))
      const first = await query(),
        last = await query('&page=2'),
        all = await query('&format=xlsx')
      assert.equal(first.analysis.find(g => g.group === 'الدفع')?.collected, '23200.00')
      assert.equal(first.rows[0].itemDiscount, '0.00')
      assert.equal(first.rows[0].invoiceDiscount, '100.00')
      assert.equal(first.rows.length, 25)
      assert.equal(last.rows.length, 2)
      assert.equal(all.rows.length, 27)
      assert.deepEqual(first.summary, all.summary)
      assert.deepEqual(last.summary, all.summary)
      assert.equal(first.summary['صافي المبالغ المحصلة'], '23200.00')
      assert.equal((await query('&refund=partial')).rows[0].collected, '700.00')
      assert.equal((await query('&refund=full')).rows[0].collected, '0.00')
      assert.equal((await query('&discount=no')).count, 0)
      assert.equal(strFromU8(unzipSync(workbook(all))['xl/worksheets/sheet2.xml']).match(/<row /g)?.length, 28)
      const cancelled = await invoiceReport(
        cashier,
        new URLSearchParams('report=cancelled&prepared=served&stage=served'),
      )
      assert.ok(cancelled.count > 0)
      assert.ok(cancelled.rows.every((r) => r.stage === 'served'))
      await assert.rejects(reportDetail({ ...cashier, branchId: '0' }, first.rows[0].id))
      await assert.rejects(invoiceReport(a, new URLSearchParams('report=paid&format=xlsx')))
    },
  )
  await t.test('oversize workbook and print fail explicitly before loading details', async () => {
    await prisma.order.createMany({
      data: Array.from({ length: 2001 }, () => ({
        branchId, cafeTableId: table.id, orderNumber: unique(), orderRef: unique() + unique(),
        orderType: 'dine_in', status: 'cancelled', paymentStatus: 'unpaid', source: 'pos',
        cancelledAt: new Date('2023-02-20T10:00:00Z'), total: 1, itemsSubtotal: 1,
      })),
    })
    for (const format of ['xlsx', 'print']) {
      const params = new URLSearchParams('report=cancelled&preset=custom&from=2023-02-20&to=2023-02-20&format=' + format)
      await assert.rejects(invoiceReport(cashier, params), { status: 413 })
    }
  })
})
