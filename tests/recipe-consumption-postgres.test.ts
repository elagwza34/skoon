import { adjustOrderItem } from '../src/lib/staff-order-item-adjustment'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { prisma as db } from '../src/lib/prisma'
import type { StaffSession } from '../src/lib/session'
import { createPosOrder } from '../src/lib/staff-pos-write'
import { finalizeOrderPayment as cash, confirmElectronicPayment as card } from '../src/lib/staff-payments-write'
import { sendOrderToKitchen as send, transitionOrderStatus as move, serveOrderItems } from '../src/lib/staff-orders'
import { saveProductRecipe } from '../src/lib/staff-product-recipes'
import { getStaffInventory } from '../src/lib/staff-inventory'
import { getCashierInvoices } from '../src/lib/staff-invoices'

const url = new URL(process.env.DATABASE_URL || 'http://invalid')
const safe = url.hostname === '127.0.0.1' && url.pathname === '/sokoon_invoice_test' && !url.search

test('recipe lifecycle in isolated PostgreSQL', { skip: !safe }, async () => {
  const unique = () => randomUUID().slice(0, 10)
  const code = unique()
  const { id: branchId } = await db.cafeBranch.create({ data: { code, name: code } })
  async function employee(role: StaffSession['role'], open = true): Promise<StaffSession> {
    const user = await db.user.create({
      data: {
        id: randomUUID(),
        name: role + unique(),
        branchId,
        roleId: (await db.role.findUniqueOrThrow({ where: { slug: role } })).id,
      },
    })
    if (open) await db.shift.create({ data: { branchId, cashierId: user.id, status: 'open', openBy: user.name } })
    return { id: user.id, name: user.name, email: null, role, permissions: [], branchId: String(branchId) }
  }
  const cashier = await employee('cashier'),
    waiter = await employee('waiter'),
    kitchen = await employee('kitchen')
  const owner = await employee('owner', false)
  async function stock(unit: string, qty = 1000) {
    const { id } = await db.inventoryItem.create({ data: { name: unique(), branchId, unit, currentStock: qty } })
    await db.inventoryBatch.create({
      data: {
        branchId,
        inventoryItemId: id,
        originalQuantity: qty,
        remainingQuantity: qty,
        remainingCostQuantity: qty,
        unitCost: 1,
        receivedAt: new Date(),
      },
    })
    return id
  }
  const coffee = await stock('g'),
    milk = await stock('ml'),
    sugar = await stock('g')
  const { id: categoryId } = await db.category.create({ data: { branchId, name: code, slug: code } })
  async function product(inventoryItemId?: bigint) {
    return (await db.product.create({ data: { name: unique(), price: 50, branchId, categoryId, inventoryItemId } })).id
  }
  const cap = await product()
  async function recipe(id: bigint, items: [bigint, number][], yieldQuantity = '1') {
    await saveProductRecipe(owner, String(id), {
      mode: 'recipe',
      yieldQuantity,
      ingredients: items.map(([key, amount]) => ({
        inventoryItemId: String(key),
        quantity: String(amount),
        wastePercent: '0',
      })),
    })
  }
  await recipe(cap, [
    [coffee, 18],
    [milk, 150],
    [sugar, 10],
  ])
  async function sale(id = cap, qty = 1, actor = cashier, takeaway = false, extra?: bigint, options = {}) {
    const table = await db.cafeTable.create({
      data: { branchId, number: unique().slice(0, 6), publicToken: randomUUID().replaceAll('-', '').slice(0, 16) },
    })
    const order = await createPosOrder(
      actor,
      {
        orderType: takeaway ? 'takeaway' : 'dine_in',
        ...(!takeaway && { tableId: String(table.id) }),
        items: [{ productId: String(id), qty, ...options }, ...(extra ? [{ productId: String(extra), qty: 1 }] : [])],
      },
      randomUUID(),
    )
    return order.id
  }
  const balance = async (id = coffee) =>
    Number((await db.inventoryItem.findUniqueOrThrow({ where: { id } })).currentStock)
  const counts = async () =>
    Promise.all([balance(), balance(milk), balance(sugar), db.inventoryTransaction.count({ where: { branchId } })])
  const pay = { method: 'cash', received: 500 }
  const direct = await sale(cap, 2)
  const invoice = async (id: string) => (await getCashierInvoices(cashier, { orderId: BigInt(id) }))[0]
  const lines = (id: string) => db.orderItem.findMany({ where: { orderId: BigInt(id), isVoided: false } })
  const version = async (id: string) => (await invoice(id)).updatedAt!
  const status = (id: string) => db.order.findUniqueOrThrow({ where: { id: BigInt(id) } })
  const prepare = async (id: string) => {
    await move(kitchen, id, 'preparing')
    await move(kitchen, id, 'ready')
  }
  const check = async (name: string, expected: number[]) => {
    const actual = await counts()
    assert.deepEqual(actual, expected, name)
    console.log(name, actual)
  }
  const directInput = { ...pay, servedVersion: await version(direct), idempotencyKey: randomUUID() }
  await assert.rejects(cash(cashier, direct, pay), /تقديم/)
  await assert.rejects(cash(waiter, direct, directInput))
  await assert.rejects(cash(await employee('cashier', false), direct, directInput), /وردية/)
  await assert.rejects(cash(cashier, direct, { ...pay, servedVersion: new Date(0).toISOString() }))
  assert.equal(await db.inventoryReservation.count({ where: { branchId } }), 0)
  await cash(cashier, direct, directInput)
  await check('direct two', [964, 700, 980, 3])
  assert.equal((await status(direct)).status, 'served')
  assert.equal((await lines(direct))[0].servedQuantity, 2)
  await cash(cashier, direct, directInput)
  await assert.rejects(cash(cashier, direct, pay))
  assert.equal((await invoice(direct)).remaining, '0.00')
  await invoice(direct)
  await check('retry and receipt', [964, 700, 980, 3])
  assert.equal(await db.auditLog.count({ where: { branchId, action: 'order.handover' } }), 1)
  assert.equal(await db.orderStatusHistory.count({ where: { orderId: BigInt(direct), toStatus: 'served' } }), 1)
  const dine = await sale(cap, 1, waiter)
  await send(waiter, dine)
  await send(waiter, dine)
  await check('dispatch', [964, 700, 980, 3])
  const dashboard = async () => (await getStaffInventory(owner)).items.find((i) => i.id === String(coffee))!
  assert.equal((await dashboard()).reservedQty, '18.000')
  assert.equal((await dashboard()).availableQty, '946.000')
  await assert.rejects(cash(cashier, dine, pay))
  await prepare(dine)
  await move(waiter, dine, 'served')
  await check('served one', [946, 550, 970, 6])
  assert.equal(Number((await dashboard()).qty), 946)
  assert.equal(Number((await dashboard()).reservedQty), 0)
  await cash(cashier, dine, pay)
  await check('closed', [946, 550, 970, 6])
  const espresso = await product()
  await recipe(espresso, [[coffee, 24]], '2')
  const mixed = await sale(espresso, 1, waiter, false, cap)
  await send(waiter, mixed)
  await recipe(espresso, [[coffee, 15]])
  await prepare(mixed)
  await move(waiter, mixed, 'served')
  await check('shared and recipe snapshot', [916, 400, 960, 10])
  const takeaway = await sale(espresso, 1, cashier, true)
  const electronic = {
    method: 'card',
    externalTransactionReference: randomUUID(),
    electronicPaymentConfirmed: true,
    idempotencyKey: randomUUID(),
  }
  await card(cashier, takeaway, electronic)
  await card(cashier, takeaway, electronic)
  await send(cashier, takeaway)
  assert.equal((await dashboard()).reservedQty, '15.000')
  await check('prepaid', [916, 400, 960, 10])
  await prepare(takeaway)
  const handover = {
    items: [{ orderItemId: String((await lines(takeaway))[0].id), quantity: 1 }],
    idempotencyKey: randomUUID(),
  }
  await serveOrderItems(cashier, takeaway, handover)
  await serveOrderItems(cashier, takeaway, handover)
  await check('takeaway', [901, 400, 960, 11])
  const cancel = await sale(espresso, 1, waiter)
  await send(waiter, cancel)
  await move(cashier, cancel, 'cancelled', 'cancel test')
  assert.equal((await dashboard()).reservedQty, '0.000')
  await check('released', [901, 400, 960, 11])
  const waste = await sale(espresso, 1, waiter)
  await send(waiter, waste)
  await prepare(waste)
  await move(cashier, waste, 'cancelled', 'waste test')
  await check('waste', [886, 400, 960, 12])
  assert.equal(await db.wasteEvent.count({ where: { branchId, responsibleId: kitchen.id } }), 1)
  assert.equal(await db.employeeAccountability.count({ where: { branchId, employeeId: kitchen.id } }), 1)
  await move(cashier, mixed, 'cancelled', 'returned served')
  await check('return', [886, 400, 960, 12])

  const convert = await product()
  const kg = await stock('kg', 1),
    litre = await stock('لتر', 2)
  const converted = [
    { inventoryItemId: String(kg), quantity: '18', inputUnit: 'g', wastePercent: '0' },
    { inventoryItemId: String(litre), quantity: '150', inputUnit: 'ml', wastePercent: '0' },
    { inventoryItemId: String(coffee), quantity: '0.018', inputUnit: 'kg', wastePercent: '0' },
    { inventoryItemId: String(milk), quantity: '0.15', inputUnit: 'L', wastePercent: '0' },
  ]
  await saveProductRecipe(owner, String(convert), { mode: 'recipe', yieldQuantity: '1', ingredients: converted })
  const metric = await sale(convert)
  await cash(cashier, metric, { ...pay, servedVersion: await version(metric) })
  assert.equal(await balance(kg), 0.982)
  assert.equal(await balance(litre), 1.85)
  await check('conversion', [868, 250, 960, 16])
  const initialCount = await db.order.count({ where: { branchId } })
  await assert.rejects(sale(cap, 2, cashier, true), /المخزون/)
  assert.equal(await db.order.count({ where: { branchId } }), initialCount)
  await check('insufficient', [868, 250, 960, 16])
  const packStock = await stock('piece', 1)
  const pack = await product(packStock)
  const competing = [await sale(pack, 1, waiter), await sale(pack, 1, waiter)]
  const outcomes = await Promise.allSettled(competing.map((id) => send(waiter, id)))
  assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1)
  const winner = competing[outcomes.findIndex((o) => o.status === 'fulfilled')]
  const racingTakeaway = await sale(espresso, 1, cashier, true)
  await recipe(espresso, [[coffee, 9999]])
  await assert.rejects(cash(cashier, racingTakeaway, pay), /المخزون/)
  assert.equal((await status(racingTakeaway)).paymentStatus, 'unpaid')
  await recipe(espresso, [[coffee, 15]])
  await prepare(winner)
  await move(waiter, winner, 'served')
  assert.equal(await balance(packStock), 0)
  await check('packaged race', [868, 250, 960, 17])
  const partial = await sale(espresso, 4, waiter)
  await send(waiter, partial)
  const original = (await lines(partial))[0]
  await adjustOrderItem(waiter, partial, String(original.id), {
    action: 'quantity',
    targetQuantity: 3,
    expectedUpdatedAt: original.updatedAt.toISOString(),
    reason: 'remove first unit',
    idempotencyKey: randomUUID(),
  })
  assert.equal((await dashboard()).reservedQty, '45.000')
  const line = (await lines(partial))[0]
  await adjustOrderItem(waiter, partial, String(line.id), {
    action: 'quantity',
    targetQuantity: 2,
    expectedUpdatedAt: line.updatedAt.toISOString(),
    reason: 'reduce order',
    idempotencyKey: randomUUID(),
  })
  assert.equal((await dashboard()).reservedQty, '30.000')
  await prepare(partial)
  await move(waiter, partial, 'served')
  await check('quantity', [838, 250, 960, 18])
  const variantProduct = await product()
  await recipe(variantProduct, [[sugar, 99]])
  const variant = await db.productVariant.create({
    data: { productId: variantProduct, combinationKey: 'size', price: 50 },
  })
  const group = await db.productOption.create({ data: { name: 'extra', branchId, type: 'single' } })
  await db.productOptionAssignment.create({ data: { productId: variantProduct, productOptionId: group.id } })
  const option = await db.productOptionValue.create({ data: { productOptionId: group.id, value: 'sugar' } })
  await saveProductRecipe(owner, String(variantProduct), {
    mode: 'variant',
    variantId: String(variant.id),
    ingredients: [{ inventoryItemId: String(coffee), quantity: '8' }],
  })
  await saveProductRecipe(owner, String(variantProduct), {
    mode: 'modifier',
    optionId: String(option.id),
    ingredients: [{ inventoryItemId: String(sugar), quantity: '3' }],
  })
  const custom = await sale(variantProduct, 2, cashier, false, undefined, {
    variantId: String(variant.id),
    modifierSelections: [{ groupId: String(group.id), valueIds: [String(option.id)] }],
  })
  await card(cashier, custom, {
    ...electronic,
    externalTransactionReference: randomUUID(),
    idempotencyKey: randomUUID(),
    servedVersion: await version(custom),
  })
  await check('variant + modifier', [822, 250, 954, 20])
  const rollback = await sale(cap, 1, waiter)
  await send(waiter, rollback)
  await prepare(rollback)
  await db.inventoryBatch.updateMany({ where: { inventoryItemId: milk }, data: { expiresAt: new Date(0) } })
  await assert.rejects(move(waiter, rollback, 'served'))
  assert.equal((await status(rollback)).status, 'ready')
  assert.equal((await dashboard()).reservedQty, '18.000')
  await check('rolled back', [822, 250, 954, 20])
  const plain = await sale(await product())
  await cash(cashier, plain, pay)
  await check('untracked', [822, 250, 954, 20])
  assert.equal(
    await db.inventoryTransaction.count({
      where: { branchId, type: 'consumption', referenceType: 'order_served', createdById: { not: null } },
    }),
    19,
  )
  const revised = await sale(espresso, 3, waiter)
  await send(waiter, revised)
  await prepare(revised)
  await recipe(espresso, [[coffee, 24]])
  const preparedLine = (await lines(revised))[0]
  await adjustOrderItem(cashier, revised, String(preparedLine.id), {
    action: 'quantity',
    targetQuantity: 2,
    expectedUpdatedAt: preparedLine.updatedAt.toISOString(),
    reason: 'two portions remain',
    idempotencyKey: randomUUID(),
  })
  await check('prepared reduction', [807, 250, 954, 21])
  await move(waiter, revised, 'served')
  await check('retained at original recipe', [777, 250, 954, 22])
})
