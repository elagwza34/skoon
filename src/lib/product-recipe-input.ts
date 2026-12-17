import { z } from 'zod'
import { hasPermission, ROLE } from './authz'

export function canManageProductRecipe(role: string, permissions: readonly string[]) {
  return role === ROLE.OWNER || (role === ROLE.MANAGER && hasPermission(permissions, 'inventory.manage'))
}

export const recipeEntityId = z.string().refine(value =>
  /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n)

const measure = z.string().regex(/^\d{1,8}(?:\.\d{1,3})?$/).refine(value => Number(value) > 0)
const yieldQuantity = z.string().regex(/^\d{1,8}(?:\.\d{1,2})?$/).refine(value => Number(value) > 0)
const waste = z.string().regex(/^\d{1,3}(?:\.\d{1,2})?$/).refine(value => Number(value) <= 100)
const ingredient = z.object({ inventoryItemId: recipeEntityId, quantity: measure, inputUnit: z.string().max(20).optional() }).strict()
const ingredientWithWaste = ingredient.extend({ wastePercent: waste })
const unique = (items: { inventoryItemId: string }[]) => new Set(items.map(item => item.inventoryItemId)).size === items.length

export const productRecipeInput = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('recipe'), yieldQuantity,
    ingredients: z.array(ingredientWithWaste).min(1).max(100).refine(unique) }).strict(),
  z.object({ mode: z.literal('direct'), inventoryItemId: recipeEntityId }).strict(),
  z.object({ mode: z.literal('untracked') }).strict(),
  z.object({ mode: z.literal('variant'), variantId: recipeEntityId,
    ingredients: z.array(ingredient).max(100).refine(unique) }).strict(),
  z.object({ mode: z.literal('modifier'), optionId: recipeEntityId,
    ingredients: z.array(ingredient).max(100).refine(unique) }).strict(),
])
