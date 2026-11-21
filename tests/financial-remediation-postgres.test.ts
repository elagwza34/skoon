/** Opt-in acceptance against a newly provisioned local scratch database only. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

const target = process.env.SKOON_REMEDIATION_TEST_DATABASE_URL
function isolated() {
  if (!target || target !== process.env.DATABASE_URL) return false
  const url = new URL(target)
  return url.hostname === '127.0.0.1' && url.pathname === '/skoon_financial_test' && process.env.SKOON_REMEDIATION_TEST_ACK === 'fresh-local-scratch-only'
}

test('financial remediation PostgreSQL concurrency and ledger acceptance', { skip: isolated() ? false : 'Fresh isolated local test database required' }, async t => {
  const { PrismaClient } = await import('@prisma/client')
  const db = new PrismaClient({ datasources: { db: { url: target! } } })
  ;(globalThis as any).prisma = db
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
  const role = await db.role.upsert({ where: { slug: 'owner' }, create: { slug: 'owner', name: 'Owner' }, update: {} })
  const branch = await db.cafeBranch.create({ data: { code: `FIX-${suffix}`, name: 'Isolated financial remediation' } })
  const user = await db.user.create({ data: { id: randomUUID(), branchId: branch.id, roleId: role.id, name: 'Audit owner' } })
  const table = await db.cafeTable.create({ data: { branchId: branch.id, number: '1', publicToken: randomUUID().replaceAll('-', '').slice(0, 16) } })
  const owner = { id: user.id, role: 'owner' as const, branchId: branch.id.toString(), permissions: [], name: user.name, email: null }
  const payments = await import('../src/lib/staff-payments-write')
  const float = await import('../src/lib/staff-float')
  const payroll = await import('../src/lib/staff-payroll-write')
  const { assignInvoiceDebt, getOwnerInvoiceDebts } = await import('../src/lib/staff-invoice-debts')
  const { getCashierInvoices } = await import('../src/lib/staff-invoices')
  const { openShift } = await import('../src/lib/staff-shifts')
  const { groupInvoiceDebts, resolveInvoiceRange } = await import('../src/lib/owner-invoice-view')
  const { getProductRecipe, saveProductRecipe } = await import('../src/lib/staff-product-recipes')
  const { createStockIngredient, recordInventoryMovement } = await import('../src/lib/staff-inventory-write')
  const { consumeOrderReservations, reserveOrderInventory, serveOrderItemInventory } = await import('../src/lib/staff-inventory-engine')
  const { getStaffInventory } = await import('../src/lib/staff-inventory')
  const order = () => db.order.create({ data: { branchId: branch.id, cafeTableId: table.id, orderNumber: `FIX-${randomUUID().slice(0, 8)}`, orderRef: randomUUID().replaceAll('-', '').slice(0, 24), status: 'served', source: 'pos', itemsSubtotal: '100', total: '100', paymentStatus: 'unpaid' } })
  try {
    await t.test('recipe changes preserve existing reservations and extras combine into a single deduction', async () => {
      const managerRole = await db.role.upsert({ where: { slug: 'manager' }, create: { slug: 'manager', name: 'Manager' }, update: {} })
      const staff = await db.user.create({ data: { id: randomUUID(), branchId: branch.id, roleId: managerRole.id, name: 'Recipe manager' } })
      const manager = { ...owner, id: staff.id, role: 'manager' as const, permissions: ['inventory.manage'] }
      const addStock = async (name: string, unit: string) => {
        const item = await createStockIngredient(manager, { branchId: branch.id.toString(), name, unit })
        await recordInventoryMovement(manager, item.id, { type: 'inbound', quantity: '1000', unitCost: '1' })
        return item.id
      }
      const coffee = await addStock('Coffee', 'g')
      const milk = await addStock('Milk', 'ml')
      const category = await db.category.create({ data: { branchId: branch.id, name: 'Recipe drinks', slug: `drinks-${suffix}` } })
      const product = await db.product.create({ data: { branchId: branch.id, categoryId: category.id, name: 'Latte', price: '100' } })
      const variant = await db.productVariant.create({ data: { productId: product.id, combinationKey: 'large', price: '100' } })
      const group = await db.productOption.create({ data: { branchId: branch.id, name: 'Extras', type: 'single' } })
      const option = await db.productOptionValue.create({ data: { productOptionId: group.id, value: 'Extra shot' } })
      await db.productOptionAssignment.create({ data: { productId: product.id, productOptionId: group.id } })
      const id = product.id.toString()
      const ingredient = (inventoryItemId: string, quantity: string) => ({ inventoryItemId, quantity })
      const size = (coffeeAmount: string) => ({ mode: 'variant', variantId: variant.id.toString(), ingredients: [ingredient(coffee, coffeeAmount), ingredient(milk, '220')] })
      const addLine = async (orderId: bigint, quantity: number) => db.orderItem.create({
        data: { orderId, productId: product.id, productVariantId: variant.id, productName: product.name,
          quantity, unitPrice: '100', lineTotal: String(100 * quantity),
          optionsSnapshot: { version: 1, groups: [{ optionId: option.id.toString() }] } },
      })
      const untrackedOrder = await order()
      const untrackedLine = await addLine(untrackedOrder.id, 1)
      await db.$transaction(tx => reserveOrderInventory(tx, untrackedOrder.id))
      assert.equal((await db.orderItem.findUniqueOrThrow({ where: { id: untrackedLine.id } })).inventoryTrackedAtDispatch, false)
      await assert.rejects(saveProductRecipe({ ...manager, role: 'cashier' }, id, size('22')), { status: 403 })
      await saveProductRecipe(manager, id, {
        mode: 'recipe', yieldQuantity: '1',
        ingredients: [{ ...ingredient(coffee, '18'), wastePercent: '0' }, { ...ingredient(milk, '150'), wastePercent: '0' }],
      })
      await saveProductRecipe(owner, id, size('22'))
      await saveProductRecipe(manager, id, { mode: 'modifier', optionId: option.id.toString(), ingredients: [ingredient(coffee, '4.125')] })
      const workspace = await getProductRecipe(manager, id)
      assert.equal(workspace.modifiers[0].ingredients[0].quantity, '4.125')
      assert.equal(workspace.base.mode, 'recipe')
      await db.$transaction(tx => serveOrderItemInventory(tx, untrackedOrder.id, untrackedLine.id, 1, manager.id))
      assert.equal(await db.inventoryTransaction.count({ where: { orderItemId: untrackedLine.id } }), 0)
      const firstOrder = await order()
      const firstLine = await addLine(firstOrder.id, 2)
      await db.$transaction(tx => reserveOrderInventory(tx, firstOrder.id))
      const coffeeReservation = (orderItemId: bigint) => db.inventoryReservation.findUniqueOrThrow({
        where: { orderItemId_inventoryItemId: { orderItemId, inventoryItemId: BigInt(coffee) } },
      })
      assert.equal((await coffeeReservation(firstLine.id)).quantity.toFixed(3), '52.250')
      await saveProductRecipe(manager, id, size('24'))
      await db.$transaction(tx => serveOrderItemInventory(tx, firstOrder.id, firstLine.id, 1, manager.id))
      assert.equal((await coffeeReservation(firstLine.id)).consumedQuantity.toFixed(3), '26.125')
      assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: BigInt(coffee) } })).currentStock.toFixed(3), '973.875')
      const stock = (await getStaffInventory(manager)).items.find(item => item.id === coffee)!
      assert.equal(stock.reservedQty, '26.125')
      const secondOrder = await order()
      const secondLine = await addLine(secondOrder.id, 1)
      await db.$transaction(tx => reserveOrderInventory(tx, secondOrder.id))
      assert.equal((await coffeeReservation(secondLine.id)).quantity.toFixed(3), '28.125')
      await db.$transaction(tx => consumeOrderReservations(tx, secondOrder.id, manager.id, 'waste', 'Cancelled after preparation'))
      assert.equal((await coffeeReservation(secondLine.id)).status, 'consumed')
      assert.equal(await db.wasteEvent.count({ where: { orderItemId: secondLine.id } }), 2)
    })
    await t.test('invoice debt is recorded once and collected through the original invoice', async () => {
      const invoice = await order()
      const staffRole = await db.role.upsert({ where: { slug: 'cashier' }, create: { slug: 'cashier', name: 'Cashier' }, update: {} })
      const worker = await db.user.create({ data: { id: randomUUID(), branchId: branch.id, roleId: staffRole.id, name: 'Invoice debtor' } })
      await db.payment.create({ data: { orderId: invoice.id, branchId: branch.id, amount: '30', amountDue: '100', method: 'cash', status: 'completed' } })
      const input = { debtorId: worker.id, reason: 'Verified consumption', expectedAmount: '70.00' }
      await assert.rejects(assignInvoiceDebt({ ...owner, role: 'cashier' }, invoice.id.toString(), input), { status: 403 })
      await assert.rejects(assignInvoiceDebt(owner, invoice.id.toString(), { ...input, expectedAmount: '100.00' }), { status: 409 })
      const assigned = await assignInvoiceDebt(owner, invoice.id.toString(), input)
      assert.deepEqual(await assignInvoiceDebt(owner, invoice.id.toString(), input), assigned)
      await assert.rejects(assignInvoiceDebt(owner, invoice.id.toString(), { ...input, debtorId: owner.id }), { status: 409 })
      assert.equal(await db.payment.count({ where: { orderId: invoice.id } }), 1)
      assert.equal(await db.auditLog.count({ where: { action: 'invoice.debt.assign', entityId: invoice.id } }), 1)
      assert.equal((await db.order.findUniqueOrThrow({ where: { id: invoice.id } })).paymentStatus, 'unpaid')

      const cashier = { ...owner, id: worker.id, name: worker.name, role: 'cashier' as const }
      const shift = await openShift(cashier, { openingCash: 0 })
      const payment = await payments.finalizeOrderPayment(cashier, invoice.id.toString(), { method: 'cash', received: '70.00', idempotencyKey: randomUUID() })
      assert.equal((await db.payment.findUniqueOrThrow({ where: { id: BigInt(payment.paymentId) } })).shiftId, BigInt(shift.id))
      const [settled] = await getCashierInvoices(owner, { orderId: invoice.id })
      const workspace = await getOwnerInvoiceDebts(owner)
      const [reported] = groupInvoiceDebts([{ ...settled, debt: workspace.debts[settled.id] }], resolveInvoiceRange('all', '', ''))
      assert.deepEqual([reported.amount, reported.paid, reported.remaining, reported.invoices[0].status], ['70.00', '70.00', '0.00', 'paid'])
    })
    await t.test('concurrent invoice assignments have only one debtor', async () => {
      const invoice = await order()
      const competingOwner = await db.user.create({ data: { id: randomUUID(), roleId: role.id, name: 'Second owner' } })
      const assign = (debtorId: string) => assignInvoiceDebt(owner, invoice.id.toString(), { debtorId, reason: 'Verified debt', expectedAmount: '100.00' })
      const results = await Promise.allSettled([assign(owner.id), assign(competingOwner.id)])
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
      assert.equal((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.status, 409)
      assert.equal(await db.invoiceDebt.count({ where: { orderId: invoice.id } }), 1)
      assert.equal(await db.payment.count({ where: { orderId: invoice.id } }), 0)
    })
    await t.test('same bank reference concurrently settles exactly one of two orders', async () => {
      const [one, two] = await Promise.all([order(), order()])
      const input = { method: 'instapay', electronicPaymentConfirmed: true, externalTransactionReference: `BANK-${suffix}` }
      const results = await Promise.allSettled([payments.confirmElectronicPayment(owner, one.id.toString(), input), payments.confirmElectronicPayment(owner, two.id.toString(), input)])
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
      const rejection = results.find(result => result.status === 'rejected') as PromiseRejectedResult
      assert.equal(rejection.reason.status, 409)
      assert.equal(await db.payment.count({ where: { branchId: branch.id, transactionRef: input.externalTransactionReference } }), 1)
      const paid = await db.payment.findFirstOrThrow({ where: { branchId: branch.id, transactionRef: input.externalTransactionReference } })
      const other = paid.orderId === one.id ? two : one
      await assert.rejects(db.payment.create({ data: { branchId: branch.id, orderId: other.id, amount: '100', amountDue: '100', method: 'instapay', status: 'completed', transactionRef: input.externalTransactionReference } }), (error: any) => error.code === 'P2002')
    })
    await t.test('concurrent transfer retries post one balanced pair and spent funding cannot be reversed', async () => {
      await db.financialMovement.createMany({ data: [
        { branchId: branch.id, type: 'fixed_float_baseline', amount: '0', sourceAccount: 'OPENING_RECONCILIATION', destinationAccount: 'FIXED_FLOAT', reason: 'Verified fixture baseline' },
        { branchId: branch.id, type: 'main_safe_deposit', amount: '100', sourceAccount: 'CASHIER_TILL', destinationAccount: 'MAIN_SAFE', reason: 'Fixture deposit' },
      ] })
      const key = randomUUID()
      const [first, retry] = await Promise.all([float.transferMainSafeToFixedFloat(owner, 60, 'Fixture transfer', key), float.transferMainSafeToFixedFloat(owner, 60, 'Fixture transfer', key)])
      assert.deepEqual(first, retry)
      assert.equal((await float.getSharedFloatSummary(owner)).available, '60.00')
      assert.equal((await float.getMainSafeSummary(owner)).balance, '40.00')
      await db.financialMovement.create({ data: { branchId: branch.id, type: 'fixed_float_advance', amount: '60', sourceAccount: 'FIXED_FLOAT', destinationAccount: 'CASHIER_ADVANCE', reason: 'Fixture spent funding', actorId: owner.id } })
      await assert.rejects(float.reverseFixedFloatMovement(owner, first.additionId, 'Reverse spent funding'), (error: any) => error.status === 409)
      assert.equal((await float.getSharedFloatSummary(owner)).available, '0.00')
    })
    await t.test('concurrent reviews cannot regress payroll; zero-net line settles and run closes', async () => {
      const period = await db.payrollPeriod.upsert({ where: { startsOn_endsOn: { startsOn: new Date('2026-08-01'), endsOn: new Date('2026-08-30') } }, create: { startsOn: new Date('2026-08-01'), endsOn: new Date('2026-08-30'), createdById: owner.id }, update: {} })
      const run = await db.payrollRun.create({ data: { branchId: branch.id, periodId: period.id, createdById: owner.id } })
      const line = await db.payrollLine.create({ data: { payrollRunId: run.id, employeeId: owner.id, grossAmount: '0', deductionAmount: '0', netAmount: '0', snapshot: {} } })
      const results = await Promise.allSettled([payroll.transitionPayrollRun(owner, run.id, 'review'), payroll.transitionPayrollRun(owner, run.id, 'review')])
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
      await payroll.transitionPayrollRun(owner, run.id, 'approve')
      await assert.rejects(payroll.transitionPayrollRun(owner, run.id, 'review'), (error: any) => error.status === 409)
      assert.equal((await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } })).status, 'paid')
      assert.equal(await db.payrollPayment.count({ where: { payrollLineId: line.id } }), 0)
      assert.equal((await payroll.transitionPayrollRun(owner, run.id, 'close')).status, 'closed')
      assert.equal((await db.payrollPeriod.findUniqueOrThrow({ where: {id: period.id} })).status, 'paid')
    })
    await t.test('leading-zero advance IDs share one repayment lock and preserve every cent', async () => {
      const advance = await db.employeeAdvance.create({ data: { branchId: branch.id, employeeId: owner.id, requestedById: owner.id, status: 'approved', amount: '100', reason: 'Verified fixture advance' } })
      const { recordAdvanceRepayment } = await import('../src/lib/staff-hr-financial-write')
      const [one, two] = await Promise.allSettled([
        recordAdvanceRepayment(owner, { advanceId: advance.id.toString(), amount: '60', receiptReference: 'Fixture receipt 1', idempotencyKey: randomUUID() }),
        recordAdvanceRepayment(owner, { advanceId: `0${advance.id}`, amount: '60', receiptReference: 'Fixture receipt 2', idempotencyKey: randomUUID() }),
      ])
      assert.equal([one, two].filter(result => result.status === 'fulfilled').length, 1)
      assert.equal((await db.employeeAdvance.findUniqueOrThrow({where:{id:advance.id}})).repaidAmount.toString(), '60')
    })
    await t.test('legacy unbacked funding cannot be converted into a safe deposit', async () => {
      const before = (await float.getMainSafeSummary(owner)).balance
      const addition = await db.financialMovement.create({ data: { branchId: branch.id, type: 'fixed_float_addition', amount: '100', sourceAccount: 'OPERATIONAL_EXPENSE', destinationAccount: 'FIXED_FLOAT', reason: 'Unbacked legacy fixture' } })
      await assert.rejects(float.reverseFixedFloatMovement(owner, addition.id.toString(), 'Reverse legacy addition'), (error: any) => error.status === 409)
      assert.equal((await float.getMainSafeSummary(owner)).balance, before)
    })
    await t.test('baseline and Main Safe transfer wait for the same branch lock', async () => {
      const reconciliationBranch = await db.cafeBranch.create({ data: { code: `LOCK-${suffix}`, name: 'Float lock fixture' } })
      const branchOwner = { ...owner, branchId: null }
      const branchId = reconciliationBranch.id.toString()
      const originalBalance = (await float.getMainSafeSummary(owner)).balance
      await float.depositToMainSafe(branchOwner, 10, 'Verified cash fixture', randomUUID(), branchId)
      const baselineInput = { branchId, amount: 20, reason: 'Counted cash fixture', confirmed: true, idempotencyKey: randomUUID() }
      let baseline: ReturnType<typeof float.establishFixedFloatBaseline> | undefined
      let transfer: ReturnType<typeof float.transferMainSafeToFixedFloat> | undefined
      try {
        await db.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('shared-float:' || ${branchId}))`
          async function waitForBlockedOperations(expected: number) {
            for (let attempt = 0; attempt < 50; attempt++) {
              const [{ count }] = await tx.$queryRaw<{ count: number }[]>`
                SELECT count(*)::int AS count
                FROM pg_locks AS holder
                JOIN pg_locks AS waiter USING (locktype, database, classid, objid, objsubid)
                WHERE holder.pid = pg_backend_pid() AND holder.locktype = 'advisory'
                  AND holder.granted AND NOT waiter.granted
              `
              if (count >= expected) return
              await new Promise(resolve => setTimeout(resolve, 20))
            }
            assert.fail(`Expected ${expected} operations waiting for the branch lock`)
          }
          baseline = float.establishFixedFloatBaseline(branchOwner, baselineInput)
          void baseline.catch(() => {})
          await waitForBlockedOperations(1)
          transfer = float.transferMainSafeToFixedFloat(branchOwner, 10, 'Cash transfer fixture', randomUUID(), branchId)
          void transfer.catch(() => {})
          await waitForBlockedOperations(2)
        })
      } finally {
        await Promise.all([baseline, transfer])
      }
      assert.equal((await float.getSharedFloatSummary(branchOwner, branchId)).available, '30.00')
      assert.equal((await float.getMainSafeSummary(branchOwner, branchId)).balance, '0.00')
      assert.equal((await float.getMainSafeSummary(owner)).balance, originalBalance)
    })
  } finally { await db.$disconnect() }
})
