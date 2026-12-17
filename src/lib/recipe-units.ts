// Recipe mappings store quantities in the stock item's native unit.
const units = [
  { code: 'g', alternative: 'kg', aliases: ['g', 'gm', 'gram', 'grams', 'جرام', 'غرام', 'جم', 'غ'] },
  { code: 'kg', alternative: 'g', aliases: ['kg', 'kilogram', 'كجم', 'كيلو', 'كيلوجرام', 'كيلو جرام', 'كغ'] },
  { code: 'ml', alternative: 'L', aliases: ['ml', 'milliliter', 'مل', 'ملي', 'ملى', 'مللي', 'ملليلتر'] },
  { code: 'L', alternative: 'ml', aliases: ['l', 'liter', 'litre', 'لتر', 'ل'] },
]

export function alternativeUnit(unit: string) {
  return units.find((item) => item.aliases.includes(unit.trim().toLowerCase()))?.alternative
}

export function nativeQuantity(value: string, inputUnit: string, stockUnit: string) {
  if (inputUnit === stockUnit) return value
  if (inputUnit !== alternativeUnit(stockUnit) || !/^\d{1,8}(?:\.\d{1,3})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const thousandths = BigInt(whole + fraction.padEnd(3, '0'))
  if (inputUnit === 'kg' || inputUnit === 'L') return thousandths.toString()
  if (thousandths % 1000n !== 0n) return null
  return (Number(whole) / 1000).toFixed(3)
}
