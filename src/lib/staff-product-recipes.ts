import { nativeQuantity } from '@/lib/recipe-units'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { canManageProductRecipe, productRecipeInput, recipeEntityId } from '@/lib/product-recipe-input'
import { staffCanAccessBranch, type StaffSession } from '@/lib/session'
import { CatalogError } from '@/lib/staff-catalog'
import { orderedVariantLabels } from '@/lib/order-item-variant'

function authorize(session: StaffSession, id: string) {
  if (!canManageProductRecipe(session.role, session.permissions)) throw new CatalogError('تعديل الريسبي متاح للمالك ومدير الفرع بصلاحية إدارة المخزون.', 403)
  if (!recipeEntityId.safeParse(id).success) throw new CatalogError('المنتج غير موجود.', 404)
  return BigInt(id)
}

async function findProduct(client: Prisma.TransactionClient, session: StaffSession, id: bigint) {
  const product = await client.product.findUnique({
    where: { id },
    select: {
      id: true, branchId: true, name: true, inventoryItemId: true, isActive: true, deletedAt: true,
      branch: { select: { name: true, isActive: true } },
      recipes: { where: { deletedAt: null }, select: {
        id: true, isActive: true, yieldQuantity: true, items: { orderBy: { id: 'asc' }, select: { inventoryItemId: true, quantity: true, wastePercent: true } },
      } },
      variants: { where: { archivedAt: null, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], select: {
        id: true, combinationKey: true,
        values: { select: { value: { select: { label: true, attribute: { select: { sortOrder: true } } } } } },
        inventoryMappings: { orderBy: { id: 'asc' }, select: { inventoryItemId: true, quantity: true } },
      } },
    },
  })
  if (!product || !product.isActive || product.deletedAt || !product.branch.isActive) throw new CatalogError('المنتج غير متاح.', 404)
  if (!staffCanAccessBranch(session, product.branchId)) throw new CatalogError('المنتج خارج صلاحية الفرع.', 403)
  return product
}

const serializeItems = (items: { inventoryItemId: bigint; quantity: Prisma.Decimal; wastePercent?: Prisma.Decimal }[]) =>
  items.map(item => ({ inventoryItemId: item.inventoryItemId.toString(), quantity: item.quantity.toString(), wastePercent: item.wastePercent?.toString() ?? '0' }))

function modifierScope(productId: bigint, branchId: bigint): Prisma.ProductOptionValueWhereInput {
  return { isActive: true, deletedAt: null, productOption: {
    branchId, isActive: true, deletedAt: null,
    OR: [{ productId }, { assignments: { some: { productId } } }],
  } }
}

const optionSelect = {
  id: true, value: true, productOption: { select: { name: true } },
  inventoryMappings: { orderBy: { inventoryItemId: 'asc' }, select: { inventoryItemId: true, quantity: true } },
} satisfies Prisma.ProductOptionValueSelect

export async function getProductRecipe(session: StaffSession, id: string) {
  const product = await findProduct(prisma, session, authorize(session, id))
  const [items, options] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: { branchId: product.branchId, isActive: true, isTracked: true, deletedAt: null },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, unit: true },
    }),
    prisma.productOptionValue.findMany({ where: modifierScope(product.id, product.branchId),
      select: optionSelect, orderBy: [{ productOptionId: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }] }),
  ])
  const recipe = product.recipes[0]
  return {
    name: product.name, branch: product.branch.name,
    base: {
      mode: (recipe?.isActive ? 'recipe' : product.inventoryItemId ? 'direct' : 'untracked') as 'recipe' | 'direct' | 'untracked',
      inventoryItemId: product.inventoryItemId?.toString() ?? '',
      yieldQuantity: recipe?.yieldQuantity.toString() ?? '1',
      ingredients: serializeItems(recipe?.items ?? []),
    },
    variants: product.variants.map(variant => ({
      id: variant.id.toString(),
      name: orderedVariantLabels(variant.values.map(entry => entry.value), variant.combinationKey).join(' · ') || variant.combinationKey,
      ingredients: serializeItems(variant.inventoryMappings),
    })),
    modifiers: options.map(option => ({
      id: option.id.toString(), name: `${option.productOption.name} · ${option.value}`, ingredients: serializeItems(option.inventoryMappings),
    })),
    inventory: items.map(item => ({ ...item, id: item.id.toString() })),
  }
}

export async function saveProductRecipe(session: StaffSession, id: string, input: unknown) {
  const productId = authorize(session, id)
  const parsed = productRecipeInput.safeParse(input)
  if (!parsed.success) throw new CatalogError('راجع المقادير. كميات المكونات موجبة وبحد أقصى 3 منازل عشرية، وكل مكوّن مرة واحدة. نسبة الهدر من 0 إلى 100.', 422)
  const data = parsed.data
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM products WHERE id = ${productId} FOR UPDATE`
    const product = await findProduct(tx, session, productId)
    const ids = 'ingredients' in data ? data.ingredients.map(item => BigInt(item.inventoryItemId))
      : data.mode === 'direct' ? [BigInt(data.inventoryItemId)] : []
    const active = await tx.inventoryItem.findMany({ select: { id: true, unit: true }, where: { id: { in: ids }, branchId: product.branchId, isActive: true, isTracked: true, deletedAt: null } })
    if (active.length !== ids.length) throw new CatalogError('اختَر أصناف مخزون نشطة ومتابَعة في نفس الفرع.', 422)

    if ('ingredients' in data) {
      for (const item of data.ingredients) {
        if (!item.inputUnit) continue
        const unit = active.find(row => String(row.id) === item.inventoryItemId)?.unit
        const amount = unit && nativeQuantity(item.quantity, item.inputUnit, unit)
        if (!amount || Number(amount) > 99999999.999) throw new CatalogError('راجع وحدة القياس ودقة الكمية. استخدم وحدة مخزون أصغر عند الحاجة.', 422)
        item.quantity = amount
        delete item.inputUnit
      }
    }
    if (data.mode === 'recipe' && data.ingredients.some(item => Number(item.quantity) / Number(data.yieldQuantity) * (1 + Number(item.wastePercent) / 100) < 0.001)) {
      throw new CatalogError('كمية أحد المكونات لكل وحدة أقل من 0.001. استخدم وحدة مخزون أصغر أو راجع عدد الوحدات.', 422)
    }
    const previous = product.recipes[0]
    let oldValues: Prisma.InputJsonObject = {
      mode: previous?.isActive ? 'recipe' : product.inventoryItemId ? 'direct' : 'untracked',
      inventoryItemId: product.inventoryItemId?.toString() ?? null,
      yieldQuantity: previous?.yieldQuantity.toString() ?? null,
      ingredients: serializeItems(previous?.items ?? []),
    }
    if (data.mode === 'variant') {
      const variant = product.variants.find(item => item.id.toString() === data.variantId)
      if (!variant) throw new CatalogError('الحجم غير موجود لهذا المنتج.', 404)
      oldValues = { mode: 'variant', variantId: data.variantId, ingredients: serializeItems(variant.inventoryMappings) }
      await tx.variantInventoryMapping.deleteMany({ where: { variantId: variant.id } })
      if (data.ingredients.length) await tx.variantInventoryMapping.createMany({
        data: data.ingredients.map(item => ({ variantId: variant.id, inventoryItemId: BigInt(item.inventoryItemId), quantity: item.quantity })),
      })
    } else if (data.mode === 'modifier') {
      const optionId = BigInt(data.optionId)
      await tx.$queryRaw`SELECT id FROM product_option_values WHERE id = ${optionId} FOR UPDATE`
      const option = await tx.productOptionValue.findFirst({
        where: { id: optionId, ...modifierScope(productId, product.branchId) }, select: optionSelect,
      })
      if (!option) throw new CatalogError('الإضافة غير متاحة لهذا المنتج.', 404)
      oldValues = { mode: 'modifier', optionId: data.optionId, ingredients: serializeItems(option.inventoryMappings) }
      await tx.modifierInventoryMapping.deleteMany({ where: { optionId } })
      if (data.ingredients.length) await tx.modifierInventoryMapping.createMany({
        data: data.ingredients.map(item => ({ optionId, inventoryItemId: BigInt(item.inventoryItemId), quantity: item.quantity })),
      })
    } else {
      await tx.product.update({ where: { id: productId }, data: { inventoryItemId: data.mode === 'direct' ? BigInt(data.inventoryItemId) : null } })
      if (data.mode === 'recipe') {
        const recipe = await tx.recipe.upsert({
          where: { productId }, create: { productId, yieldQuantity: data.yieldQuantity },
          update: { yieldQuantity: data.yieldQuantity, isActive: true, deletedAt: null }, select: { id: true },
        })
        await tx.recipeItem.deleteMany({ where: { recipeId: recipe.id } })
        await tx.recipeItem.createMany({ data: data.ingredients.map(item => ({
          recipeId: recipe.id, inventoryItemId: BigInt(item.inventoryItemId), quantity: item.quantity, wastePercent: item.wastePercent,
        })) })
      } else if (previous?.isActive) {
        await tx.recipe.update({ where: { id: previous.id }, data: { isActive: false } })
      }
    }
    await tx.auditLog.create({ data: {
      userId: session.id, branchId: product.branchId, action: 'product.recipe.update', entityType: 'product', entityId: productId,
      oldValues, newValues: data,
    } })
    return { saved: true }
  })
}
