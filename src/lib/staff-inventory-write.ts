import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ROLE, hasAtLeast } from '@/lib/authz'
import { staffCanAccessBranch, type StaffSession } from '@/lib/session'
import { canManageProductRecipe, recipeEntityId } from '@/lib/product-recipe-input'

/**
 * Inventory write — server-only. Manager+ only, branch-scoped.
 *
 * Movement types (stored in InventoryTransaction.type, VarChar(20)):
 *   inbound    استلام/شراء  → currentStock += qty          (qty > 0)
 *   outbound   صرف/استهلاك  → currentStock -= qty          (qty > 0, cannot exceed stock)
 *   adjustment تسوية جرد    → currentStock = countedValue  (countedValue >= 0)
 *
 * Concurrency: the item row is locked with SELECT … FOR UPDATE inside the
 * transaction, so two concurrent adjustments cannot overwrite each other
 * (no lost updates, stock never corrupted). quantityAfter is written on every
 * movement so currentStock always equals the latest quantityAfter.
 */

export type MovementType = 'inbound' | 'outbound' | 'adjustment'

export class InventoryError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'InventoryError'
    this.status = status
  }
}

export const MOVEMENT_LABELS: Record<MovementType, string> = {
  inbound: 'استلام',
  outbound: 'صرف',
  adjustment: 'تسوية جرد',
}

const movementSchema = z.object({
  type: z.enum(['inbound', 'outbound', 'adjustment']),
  // inbound/outbound: quantity to move. adjustment: the counted actual stock.
  quantity: z.preprocess(value => (
    typeof value === 'number' || (typeof value === 'string' && value.trim()) ? value : undefined
  ), z.coerce.number().min(0).max(9_999_999).refine(value => round3(value) === value, 'الكمية تقبل حتى 3 منازل عشرية')),
  notes: z.string().trim().max(255).optional(),
  unitCost: z.coerce.number().positive().max(9_999_999).optional(),
  expiresAt: z.coerce.date().optional(),
  supplierReference: z.string().trim().max(120).optional(),
})

export interface MovementResult {
  id: string
  type: MovementType
  delta: string
  quantityAfter: string
}

const inventoryItemInput = z.object({
  branchId: recipeEntityId,
  name: z.string().trim().min(1).max(100),
  unit: z.string().trim().min(1).max(20),
}).strict()

export async function createStockIngredient(session: StaffSession, input: unknown) {
  if (!canManageProductRecipe(session.role, session.permissions)) throw new InventoryError('إضافة أصناف المخزون تحتاج صلاحية إدارة المخزون.', 403)
  const parsed = inventoryItemInput.safeParse(input)
  if (!parsed.success) throw new InventoryError('اختر الفرع وأدخل اسم الصنف ووحدة القياس.', 422)
  const { name, unit } = parsed.data
  const branchId = BigInt(parsed.data.branchId)
  if (!staffCanAccessBranch(session, branchId)) throw new InventoryError('الفرع خارج صلاحياتك.', 403)
  return prisma.$transaction(async tx => {
    const [branch] = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM branches WHERE id = ${branchId} AND is_active FOR UPDATE`
    if (!branch) throw new InventoryError('الفرع غير متاح.', 404)
    if (await tx.inventoryItem.count({ where: { branchId, name: { equals: name, mode: 'insensitive' }, deletedAt: null } })) {
      throw new InventoryError('فيه صنف بنفس الاسم في الفرع.', 409)
    }
    const item = await tx.inventoryItem.create({ data: { branchId, name, unit }, select: { id: true } })
    await tx.auditLog.create({ data: { userId: session.id, branchId, action: 'inventory.item.create',
      entityType: 'inventory_item', entityId: item.id, newValues: { name, unit } } })
    return { id: item.id.toString() }
  })
}

export async function recordInventoryMovement(
  session: StaffSession,
  itemIdRaw: string,
  input: unknown,
): Promise<MovementResult> {
  if (!hasAtLeast(session.role, ROLE.MANAGER)) throw new InventoryError('غير مصرح', 403)
  if (!/^\d+$/.test(itemIdRaw)) throw new InventoryError('الصنف غير موجود', 404)

  const parsed = movementSchema.safeParse(input)
  if (!parsed.success) throw new InventoryError(parsed.error.issues[0]?.message ?? 'بيانات غير صالحة', 400)
  const { type, quantity, notes } = parsed.data
  if (type !== 'adjustment' && quantity <= 0) throw new InventoryError('الكمية يجب أن تكون أكبر من صفر.', 400)
  if (type === 'inbound' && !parsed.data.unitCost) throw new InventoryError('Unit cost is required for a receipt', 400)
  if (parsed.data.expiresAt && parsed.data.expiresAt <= new Date()) throw new InventoryError('Expiry must be in the future', 400)

  const branchId = session.role === ROLE.OWNER ? null : BigInt(session.branchId as string)
  const item = await prisma.inventoryItem.findFirst({
    where: {
      id: BigInt(itemIdRaw),
      deletedAt: null,
      isActive: true,
      ...(branchId ? { branchId } : {}),
    },
    select: { id: true, branchId: true, name: true, currentStock: true },
  })
  if (!item) throw new InventoryError('الصنف غير موجود', 404)
  if (!staffCanAccessBranch(session, item.branchId)) throw new InventoryError('Forbidden', 403)

  const result = await prisma.$transaction(async (tx) => {
    // Lock the row for the duration of the transaction (Postgres row lock).
    const locked = await tx.$queryRaw<{ current_stock: unknown }[]>`
      SELECT current_stock FROM inventory_items WHERE id = ${item.id} FOR UPDATE
    `
    const currentStock = Number(locked[0]?.current_stock ?? 0)

    let delta: number
    let newStock: number
    if (type === 'inbound') {
      delta = quantity
      newStock = round3(currentStock + quantity)
    } else if (type === 'outbound') {
      if (quantity > currentStock + 1e-9)
        throw new InventoryError('الكمية المصروفة أكبر من المخزون الحالي', 400)
      delta = -quantity
      newStock = round3(currentStock - quantity)
    } else {
      // adjustment → set to the counted value
      delta = round3(quantity - currentStock)
      newStock = round3(quantity)
    }
    if (newStock < 0) throw new InventoryError('المخزون لا يمكن أن يكون سالباً', 400)

    await tx.inventoryItem.update({
      where: { id: item.id },
      data: { currentStock: newStock.toFixed(3) },
    })

    const txn = await tx.inventoryTransaction.create({
      data: {
        inventoryItemId: item.id,
        branchId: item.branchId,
        type,
        quantity: delta.toFixed(3),
        quantityAfter: newStock.toFixed(3),
        referenceType: 'manual',
        unitCost: type === 'inbound' ? parsed.data.unitCost!.toFixed(4) : null,
        costTotal: type === 'inbound' ? (parsed.data.unitCost! * quantity).toFixed(2) : '0',
        createdById: session.id,
        notes: notes?.trim() || null,
      },
      select: { id: true },
    })

    if (type === 'inbound') {
      await tx.inventoryBatch.create({ data: {
        inventoryItemId: item.id, branchId: item.branchId,
        originalQuantity: quantity.toFixed(3), remainingQuantity: quantity.toFixed(3), remainingCostQuantity: quantity.toFixed(3),
        unitCost: parsed.data.unitCost!.toFixed(4), expiresAt: parsed.data.expiresAt ?? null,
        supplierReference: parsed.data.supplierReference || null, createdById: session.id,
      } })
    }

    return {
      id: txn.id.toString(),
      type,
      delta: delta.toFixed(3),
      quantityAfter: newStock.toFixed(3),
    }
  })

  return result
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}
