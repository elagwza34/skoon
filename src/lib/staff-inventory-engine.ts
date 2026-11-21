import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { recipeEntityId } from '@/lib/product-recipe-input'

/**
 * Inventory engine used only from authoritative order transactions.
 *
 * Physical stock is held in InventoryItem.currentStock.  An active
 * InventoryReservation makes that quantity unavailable but does not change
 * physical stock.  When a line is served, reservations become immutable
 * consumption movements.  PostgreSQL row locks serialize every stock decision.
 */

type Tx = Prisma.TransactionClient
export class StockError extends Error {
  constructor(message: string, readonly status = 409) { super(message); this.name = 'StockError' }
}

type Demand = { orderItemId: bigint; inventoryItemId: bigint; quantity: number }

function round3(n: number) { return Math.round((n + Number.EPSILON) * 1000) / 1000 }
function round2(n: number) { return Math.round((n + Number.EPSILON) * 100) / 100 }

export function proportionalReservationConsumption(remainingReservation: number, requestedUnits: number, remainingMenuUnits: number) {
  if (remainingReservation < 0 || !Number.isInteger(requestedUnits) || requestedUnits <= 0 || !Number.isInteger(remainingMenuUnits) || requestedUnits > remainingMenuUnits) throw new StockError('كمية استهلاك الحجز غير صالحة')
  return round3(remainingReservation * requestedUnits / remainingMenuUnits)
}

async function lockItem(tx: Tx, id: bigint) {
  const rows = await tx.$queryRaw<{ id: bigint; current_stock: unknown }[]>`
    SELECT id, current_stock FROM inventory_items WHERE id = ${id} FOR UPDATE
  `
  if (!rows[0]) throw new StockError('صنف المخزون غير موجود', 404)
  return Number(rows[0].current_stock)
}

async function lockBatch(tx: Tx, id: bigint) {
  await tx.$queryRaw`SELECT id FROM inventory_batches WHERE id = ${id} FOR UPDATE`
}

async function activeReservedQuantity(tx: Tx, inventoryItemId: bigint) {
  const rows = await tx.inventoryReservation.findMany({ where: { inventoryItemId, status: 'active' }, select: { quantity: true, consumedQuantity: true, releasedQuantity: true } })
  return round3(rows.reduce((sum, row) => sum + Number(row.quantity) - Number(row.consumedQuantity) - Number(row.releasedQuantity), 0))
}

export function selectedModifierIds(snapshot: Prisma.JsonValue | undefined): bigint[] {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || !Array.isArray(snapshot.groups)) return []
  const ids = new Set<bigint>()
  for (const option of snapshot.groups) {
    if (option && typeof option === 'object' && !Array.isArray(option) && typeof option.optionId === 'string'
      && recipeEntityId.safeParse(option.optionId).success) ids.add(BigInt(option.optionId))
  }
  return [...ids]
}

/** Builds demand from the product or size, plus selected extras. */
async function orderDemand(tx: Tx, orderId: bigint, onlyItemId?: bigint): Promise<Demand[]> {
  const lines = await tx.orderItem.findMany({
    where: { orderId, isVoided: false, ...(onlyItemId ? { id: onlyItemId } : {}) },
    select: {
      id: true, quantity: true, optionsSnapshot: true,
      productVariant: { select: { inventoryMappings: { select: { inventoryItemId: true, quantity: true } } } },
      product: { select: {
        inventoryItemId: true, branchId: true,
        recipes: { where: { isActive: true, deletedAt: null }, select: { yieldQuantity: true, items: { select: { inventoryItemId: true, quantity: true, wastePercent: true } } } },
      } },
    },
  })
  const selections = lines.map(line => selectedModifierIds(line.optionsSnapshot))
  const optionIds = [...new Set(selections.flat())]
  const modifierMappings = optionIds.length ? await tx.modifierInventoryMapping.findMany({
    where: { optionId: { in: optionIds } },
    select: { optionId: true, inventoryItemId: true, quantity: true, inventoryItem: { select: { branchId: true } } },
  }) : []
  const mappingsByOption = new Map<bigint, typeof modifierMappings>()
  for (const mapping of modifierMappings) {
    const rows = mappingsByOption.get(mapping.optionId) ?? []
    rows.push(mapping)
    mappingsByOption.set(mapping.optionId, rows)
  }
  const demands: Demand[] = []
  for (const [lineIndex, line] of lines.entries()) {
    const amounts = new Map<bigint, number>()
    const add = (id: bigint, quantity: number) => amounts.set(id, (amounts.get(id) ?? 0) + quantity)
    const variantMappings = line.productVariant?.inventoryMappings ?? []
    const recipe = line.product.recipes[0]
    if (variantMappings.length) {
      for (const mapping of variantMappings) add(mapping.inventoryItemId, Number(mapping.quantity))
    } else if (recipe) {
      if (line.product.inventoryItemId) throw new StockError('المنتج لا يمكن أن يملك وصفة ومخزونًا مباشرًا معًا', 422)
      const yieldQuantity = Number(recipe.yieldQuantity)
      if (yieldQuantity <= 0) throw new StockError('كمية إنتاج الوصفة غير صالحة', 422)
      for (const ingredient of recipe.items) {
        add(ingredient.inventoryItemId, Number(ingredient.quantity) / yieldQuantity * (1 + Number(ingredient.wastePercent) / 100))
      }
    } else if (line.product.inventoryItemId) {
      add(line.product.inventoryItemId, 1)
    }
    for (const id of selections[lineIndex]) {
      for (const mapping of mappingsByOption.get(id) ?? []) {
        if (mapping.inventoryItem.branchId !== line.product.branchId) throw new StockError('ربط مخزون الإضافة خارج فرع المنتج.', 422)
        add(mapping.inventoryItemId, Number(mapping.quantity))
      }
    }
    for (const [inventoryItemId, perUnit] of amounts) {
      const quantity = round3(perUnit * line.quantity)
      if (quantity <= 0) throw new StockError('مقدار أحد المكونات أقل من دقة المخزون.', 422)
      demands.push({ orderItemId: line.id, inventoryItemId, quantity })
    }
  }
  return demands
}

/**
 * Reserve all tracked inputs before a ticket can reach the kitchen. Existing
 * stock without an opening/receipt layer intentionally fails closed: historical
 * cost must be reconciled explicitly, never guessed.
 */
export async function reserveOrderInventory(tx: Tx, orderId: bigint): Promise<void> {
  const demand = await orderDemand(tx, orderId)
  await setDispatchInventorySnapshot(tx, orderId, demand)
  if (!demand.length) return
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { branchId: true } })
  if (!order) throw new StockError('الطلب غير موجود', 404)

  const existing = await tx.inventoryReservation.count({ where: { orderItem: { orderId }, status: 'active' } })
  if (existing) throw new StockError('للطلب حجز مخزون قائم بالفعل')

  const totals = new Map<string, { id: bigint; quantity: number }>()
  for (const d of demand) {
    const old = totals.get(d.inventoryItemId.toString())
    totals.set(d.inventoryItemId.toString(), { id: d.inventoryItemId, quantity: round3((old?.quantity ?? 0) + d.quantity) })
  }

  for (const total of [...totals.values()].sort((a, b) => Number(a.id - b.id))) {
    const onHand = await lockItem(tx, total.id)
    const reserved = await activeReservedQuantity(tx, total.id)
    const batches = await tx.inventoryBatch.findMany({
      where: { inventoryItemId: total.id, remainingQuantity: { gt: 0 }, OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }] },
      select: { remainingQuantity: true, remainingCostQuantity: true },
    })
    const usablePhysical = batches.reduce((sum, b) => sum + Number(b.remainingQuantity), 0)
    const usableCost = batches.reduce((sum, b) => sum + Number(b.remainingCostQuantity), 0)
    const available = onHand - reserved
    if (total.quantity > available + 1e-9 || total.quantity > usablePhysical - reserved + 1e-9 || total.quantity > usableCost - reserved + 1e-9) {
      throw new StockError('المخزون المتاح غير كافٍ أو يحتاج إلى طبقة رصيد افتتاحي موثقة', 422)
    }
  }
  await tx.inventoryReservation.createMany({ data: demand.map((d) => ({ orderItemId: d.orderItemId, inventoryItemId: d.inventoryItemId, branchId: order.branchId, quantity: d.quantity.toFixed(3) })) })
}

/** Reserve one newly-created preparation line without disturbing reservations
 * belonging to older lines on the same order. Inventory rows are locked in a
 * stable id order so concurrent kitchen/waiter work cannot over-reserve stock. */
export async function reserveOrderItemInventory(tx: Tx, orderId: bigint, orderItemId: bigint): Promise<void> {
  const demand = await orderDemand(tx, orderId, orderItemId)
  await setDispatchInventorySnapshot(tx, orderId, demand, orderItemId)
  if (!demand.length) return
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { branchId: true } })
  if (!order) throw new StockError('الطلب غير موجود', 404)
  if (await tx.inventoryReservation.count({ where: { orderItemId } })) throw new StockError('للصنف حجز مخزون قائم بالفعل')
  const totals = new Map<string, { id: bigint; quantity: number }>()
  for (const entry of demand) {
    const previous = totals.get(entry.inventoryItemId.toString())
    totals.set(entry.inventoryItemId.toString(), { id: entry.inventoryItemId, quantity: round3((previous?.quantity ?? 0) + entry.quantity) })
  }
  for (const total of [...totals.values()].sort((a, b) => Number(a.id - b.id))) {
    const onHand = await lockItem(tx, total.id)
    const [reserved, batches] = await Promise.all([
      activeReservedQuantity(tx, total.id),
      tx.inventoryBatch.findMany({ where: { inventoryItemId: total.id, remainingQuantity: { gt: 0 }, OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }] }, select: { remainingQuantity: true, remainingCostQuantity: true } }),
    ])
    const usablePhysical = batches.reduce((sum, batch) => sum + Number(batch.remainingQuantity), 0)
    const usableCost = batches.reduce((sum, batch) => sum + Number(batch.remainingCostQuantity), 0)
    if (total.quantity > onHand - reserved + 1e-9 || total.quantity > usablePhysical - reserved + 1e-9 || total.quantity > usableCost - reserved + 1e-9) {
      throw new StockError('المخزون المتاح غير كافٍ للعمل الإضافي', 422)
    }
  }
  await tx.inventoryReservation.createMany({ data: demand.map((entry) => ({ orderItemId: entry.orderItemId, inventoryItemId: entry.inventoryItemId, branchId: order.branchId, quantity: entry.quantity.toFixed(3) })) })
}

async function setDispatchInventorySnapshot(tx: Tx, orderId: bigint, demand: Demand[], orderItemId?: bigint) {
  const trackedIds = [...new Set(demand.map(item => item.orderItemId))]
  const scope = { orderId, isVoided: false, ...(orderItemId ? { id: orderItemId } : {}) }
  if (trackedIds.length) {
    await tx.orderItem.updateMany({ where: { ...scope, id: { in: trackedIds } }, data: { inventoryTrackedAtDispatch: true } })
  }
  await tx.orderItem.updateMany({
    where: { ...scope, ...(trackedIds.length ? { id: { notIn: trackedIds } } : {}) },
    data: { inventoryTrackedAtDispatch: false },
  })
}

/** Release the proportional unconsumed reservation for removed menu units. */
export async function releaseOrderItemReservationUnits(tx: Tx, orderId: bigint, orderItemId: bigint, removedUnits: number, originalUnits: number): Promise<void> {
  if (!Number.isInteger(removedUnits) || removedUnits <= 0 || removedUnits > originalUnits) throw new StockError('كمية تحرير الحجز غير صالحة')
  const reservations = await tx.inventoryReservation.findMany({ where: { orderItemId, orderItem: { orderId }, status: 'active' }, orderBy: { id: 'asc' } })
  for (const reservation of reservations) {
    const proportional = round3(Number(reservation.quantity) * removedUnits / originalUnits)
    const remaining = round3(Number(reservation.quantity) - Number(reservation.consumedQuantity) - Number(reservation.releasedQuantity))
    const release = Math.min(proportional, remaining)
    if (release <= 0) continue
    const releasedAfter = round3(Number(reservation.releasedQuantity) + release)
    const exhausted = releasedAfter + Number(reservation.consumedQuantity) >= Number(reservation.quantity) - 1e-9
    await tx.inventoryReservation.update({ where: { id: reservation.id }, data: { releasedQuantity: releasedAfter.toFixed(3), ...(exhausted ? { status: 'released', releasedAt: new Date() } : {}) } })
  }
}

export async function releaseOrderReservations(tx: Tx, orderId: bigint): Promise<void> {
  await releaseReservations(tx, { orderItem: { orderId } })
}

/** Release only one voided line's remaining active reservations. */
export async function releaseOrderItemReservations(tx: Tx, orderId: bigint, orderItemId: bigint): Promise<void> {
  await releaseReservations(tx, { orderItemId, orderItem: { orderId } })
}

async function releaseReservations(tx: Tx, where: Prisma.InventoryReservationWhereInput): Promise<void> {
  const reservations = await tx.inventoryReservation.findMany({
    where: { ...where, status: 'active' },
    select: { id: true, quantity: true, consumedQuantity: true },
  })
  for (const reservation of reservations) {
    await tx.inventoryReservation.update({ where: { id: reservation.id }, data: {
      releasedQuantity: round3(Number(reservation.quantity) - Number(reservation.consumedQuantity)).toFixed(3),
      status: 'released', releasedAt: new Date(),
    } })
  }
}

/** Store reliable preparation attribution before kitchen work begins. */
export async function markOrderPreparation(tx: Tx, orderId: bigint, employeeId: string): Promise<void> {
  await tx.orderItem.updateMany({
    where: { orderId, isVoided: false, preparationStartedAt: null },
    data: { preparationStartedAt: new Date(), preparationStartedById: employeeId },
  })
}

type ConsumeMode = 'consumption' | 'waste'

/** Converts active reservations to physical movements exactly once. */
export async function consumeOrderReservations(
  tx: Tx,
  orderId: bigint,
  actorId: string,
  mode: ConsumeMode,
  reason?: string,
  requestedItems?: readonly { orderItemId: bigint; quantity: number }[],
): Promise<void> {
  const requestedByItem = new Map((requestedItems ?? []).map((item) => [item.orderItemId.toString(), item.quantity]))
  if (requestedItems && requestedByItem.size !== requestedItems.length) throw new StockError('الصنف مكرر في طلب التقديم', 400)
  const reservations = await tx.inventoryReservation.findMany({
    where: { orderItem: { orderId }, status: 'active' },
    orderBy: { id: 'asc' },
    include: { orderItem: { select: { id: true, quantity: true, servedQuantity: true, preparationStartedById: true } }, inventoryItem: { select: { id: true, branchId: true } } },
  })
  const servedDeltas = new Map<string, number>()
  if (mode === 'consumption') {
    // Callers hold the order row lock. Menu-unit progress belongs to the line,
    // not its ingredient reservations (an untracked line has none).
    const lines = await tx.orderItem.findMany({
      where: { orderId, isVoided: false },
      select: { id: true, quantity: true, servedQuantity: true, inventoryTrackedAtDispatch: true },
    })
    for (const line of lines) {
      const id = line.id.toString()
      if (requestedItems && !requestedByItem.has(id)) continue
      const remaining = line.quantity - line.servedQuantity
      if (!requestedItems && remaining === 0) continue
      const delta = requestedByItem.get(id) ?? remaining
      if (!Number.isInteger(delta) || delta <= 0 || delta > remaining) throw new StockError('كمية التقديم غير صالحة', 409)
      servedDeltas.set(id, delta)
    }
    if (requestedItems && servedDeltas.size !== requestedByItem.size) throw new StockError('صنف التقديم غير موجود أو ملغى', 409)
    const withoutReservations = new Set([...servedDeltas.keys()].filter((id) => !reservations.some((r) => r.orderItemId.toString() === id)))
    const missing = lines.filter(line => withoutReservations.has(line.id.toString()))
    if (missing.some(line => line.inventoryTrackedAtDispatch === true)) throw new StockError('الصنف يحتاج حجز مخزون قبل التقديم', 409)
    const legacy = new Set(missing.filter(line => line.inventoryTrackedAtDispatch == null).map(line => line.id.toString()))
    if (legacy.size) {
      // Missing reservations for a tracked line are an error, never permission
      // to serve without stock consumption. Genuine untracked products pass.
      const demand = await orderDemand(tx, orderId)
      if (demand.some(entry => legacy.has(entry.orderItemId.toString()))) throw new StockError('الصنف يحتاج حجز مخزون قبل التقديم', 409)
    }
  }
  for (const reservation of reservations) {
    if (requestedItems && !requestedByItem.has(reservation.orderItemId.toString())) continue
    if (mode === 'consumption' && !servedDeltas.has(reservation.orderItemId.toString())) continue
    const lineQuantity = reservation.orderItem.quantity
    const remainingMenuUnits = lineQuantity - reservation.orderItem.servedQuantity
    const requested = requestedByItem.get(reservation.orderItemId.toString()) ?? remainingMenuUnits
    if (!Number.isInteger(requested) || requested <= 0 || requested > remainingMenuUnits) {
      throw new StockError('كمية التقديم غير صالحة', 409)
    }
    const remainingReservation = Number(reservation.quantity) - Number(reservation.consumedQuantity) - Number(reservation.releasedQuantity)
    const quantity = proportionalReservationConsumption(remainingReservation, requested, remainingMenuUnits)
    if (quantity <= 0 || quantity > remainingReservation + 1e-9) throw new StockError('حجز المخزون لا يغطي كمية التقديم', 409)
    const onHand = await lockItem(tx, reservation.inventoryItemId)
    if (onHand + 1e-9 < quantity) throw new StockError('المخزون الفعلي غير كافٍ للاستهلاك', 409)
    const batches = await tx.inventoryBatch.findMany({
      where: { inventoryItemId: reservation.inventoryItemId, remainingQuantity: { gt: 0 }, OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }] },
      orderBy: [{ expiresAt: 'asc' }, { receivedAt: 'asc' }, { id: 'asc' }],
    })
    const costLayers = await tx.inventoryBatch.findMany({
      where: { inventoryItemId: reservation.inventoryItemId, remainingCostQuantity: { gt: 0 } },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    })
    let physicalRemaining = quantity
    const physical: { id: bigint; quantity: number; unitCost: number }[] = []
    for (const batch of batches) {
      if (physicalRemaining <= 1e-9) break
      await lockBatch(tx, batch.id)
      const take = Math.min(physicalRemaining, Number(batch.remainingQuantity))
      if (take > 0) { physical.push({ id: batch.id, quantity: take, unitCost: Number(batch.unitCost) }); physicalRemaining = round3(physicalRemaining - take) }
    }
    if (physicalRemaining > 1e-9) throw new StockError('لا توجد دفعات صالحة كافية للاستهلاك', 409)
    let costRemaining = quantity
    const costing: { id: bigint; quantity: number; unitCost: number }[] = []
    for (const batch of costLayers) {
      if (costRemaining <= 1e-9) break
      await lockBatch(tx, batch.id)
      const take = Math.min(costRemaining, Number(batch.remainingCostQuantity))
      if (take > 0) { costing.push({ id: batch.id, quantity: take, unitCost: Number(batch.unitCost) }); costRemaining = round3(costRemaining - take) }
    }
    if (costRemaining > 1e-9) throw new StockError('لا توجد طبقات FIFO كافية للاستهلاك', 409)
    const costTotal = round2(costing.reduce((sum, a) => sum + a.quantity * a.unitCost, 0))
    const after = round3(onHand - quantity)
    const movement = await tx.inventoryTransaction.create({ data: {
      inventoryItemId: reservation.inventoryItemId, branchId: reservation.inventoryItem.branchId,
      orderItemId: reservation.orderItemId, type: mode, quantity: (-quantity).toFixed(3), quantityAfter: after.toFixed(3),
      unitCost: quantity ? (costTotal / quantity).toFixed(4) : '0', costTotal: costTotal.toFixed(2),
      referenceType: mode === 'waste' ? 'order_prepared_cancel' : 'order_served', referenceId: orderId,
      createdById: actorId, notes: reason ?? null,
    } })
    for (const a of physical) {
      const batch = await tx.inventoryBatch.findUniqueOrThrow({ where: { id: a.id }, select: { remainingQuantity: true } })
      await tx.inventoryBatch.update({ where: { id: a.id }, data: { remainingQuantity: round3(Number(batch.remainingQuantity) - a.quantity).toFixed(3) } })
    }
    for (const a of costing) {
      const batch = await tx.inventoryBatch.findUniqueOrThrow({ where: { id: a.id }, select: { remainingCostQuantity: true } })
      await tx.inventoryBatch.update({ where: { id: a.id }, data: { remainingCostQuantity: round3(Number(batch.remainingCostQuantity) - a.quantity).toFixed(3) } })
    }
    await tx.inventoryBatchAllocation.createMany({ data: [
      ...physical.map((a) => ({ inventoryBatchId: a.id, inventoryTransactionId: movement.id, allocationType: 'physical', quantity: a.quantity.toFixed(3), unitCost: a.unitCost.toFixed(4) })),
      ...costing.map((a) => ({ inventoryBatchId: a.id, inventoryTransactionId: movement.id, allocationType: 'fifo_cost', quantity: a.quantity.toFixed(3), unitCost: a.unitCost.toFixed(4) })),
    ] })
    await tx.inventoryItem.update({ where: { id: reservation.inventoryItemId }, data: { currentStock: after.toFixed(3) } })
    const consumedAfter = round3(Number(reservation.consumedQuantity) + quantity)
    await tx.inventoryReservation.update({ where: { id: reservation.id }, data: {
      consumedQuantity: consumedAfter.toFixed(3),
      status: consumedAfter + Number(reservation.releasedQuantity) >= Number(reservation.quantity) - 1e-9 ? 'consumed' : 'active',
      ...(consumedAfter + Number(reservation.releasedQuantity) >= Number(reservation.quantity) - 1e-9 ? { consumedAt: new Date() } : {}),
    } })
    if (mode === 'waste') {
      const waste = await tx.wasteEvent.create({ data: { branchId: reservation.inventoryItem.branchId, orderItemId: reservation.orderItemId, responsibleId: reservation.orderItem.preparationStartedById, recordedById: actorId, quantity: quantity.toFixed(3), cause: 'prepared_cancellation', reason: reason ?? 'إلغاء بعد بدء التحضير', costTotal: costTotal.toFixed(2) } })
      if (reservation.orderItem.preparationStartedById) {
        await tx.employeeAccountability.create({ data: { branchId: reservation.inventoryItem.branchId, employeeId: reservation.orderItem.preparationStartedById, wasteEventId: waste.id, amount: costTotal.toFixed(2) } })
      }
    }
  }
  if (mode === 'consumption') {
    for (const [orderItemId, delta] of servedDeltas) {
      await tx.orderItem.update({ where: { id: BigInt(orderItemId) }, data: { servedQuantity: { increment: delta } } })
    }
  }
}

/** Item-level serving entry point. Only the selected line's proportional input
 * reservations become consumption; every other line remains actively reserved. */
export async function serveOrderItemInventory(tx: Tx, orderId: bigint, orderItemId: bigint, quantity: number, actorId: string): Promise<void> {
  await consumeOrderReservations(tx, orderId, actorId, 'consumption', undefined, [{ orderItemId, quantity }])
}

/** Read model used by boards: available-to-promise always excludes reservations. */
export async function inventoryAvailability(branchId: bigint, itemId: bigint) {
  const [item, reservations] = await Promise.all([
    prisma.inventoryItem.findFirst({ where: { id: itemId, branchId, deletedAt: null }, select: { currentStock: true } }),
    prisma.inventoryReservation.findMany({ where: { branchId, inventoryItemId: itemId, status: 'active' }, select: { quantity: true, consumedQuantity: true, releasedQuantity: true } }),
  ])
  if (!item) return null
  const reserved = round3(reservations.reduce((sum, row) => sum + Number(row.quantity) - Number(row.consumedQuantity) - Number(row.releasedQuantity), 0))
  return { physical: Number(item.currentStock), reserved, available: round3(Number(item.currentStock) - reserved) }
}
