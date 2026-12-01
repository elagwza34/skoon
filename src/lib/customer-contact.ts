import { z } from 'zod'

export function normalizeCustomerPhone(value: string) {
  return value
    .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[()\s-]/g, '')
}

export const customerContactSchema = z.object({
  name: z.string().trim().min(1).max(60),
  phone: z.string().trim().max(30).transform(normalizeCustomerPhone).pipe(z.string().regex(/^\+?[0-9]{6,20}$/)),
})
