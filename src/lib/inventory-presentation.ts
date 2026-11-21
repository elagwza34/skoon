export function countDraftProgress(rows: { id: string; countedQuantity?: string | null }[]) {
  const lines: { lineId: string; countedQuantity: number }[] = []
  let missing = 0
  let invalid = 0
  for (const row of rows) {
    const value = row.countedQuantity?.trim()
    if (!value) missing++
    else if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(value)) invalid++
    else lines.push({ lineId: row.id, countedQuantity: Number(value) })
  }
  return { lines, missing, invalid }
}

export const wasteCauseLabels: Record<string, string> = {
  expired: 'منتهي الصلاحية',
  damaged: 'تالف',
  spoilage: 'فساد',
  kitchen_waste: 'هدر مطبخ',
  manual_writeoff: 'شطب يدوي',
  prepared_cancellation: 'إلغاء بعد التحضير',
}

export const inventoryDate = (value?: string | null) =>
  value ? new Date(value).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' }) : '—'

const quantityFormatter = new Intl.NumberFormat('ar-EG-u-nu-latn', { maximumFractionDigits: 3 })
export const inventoryQuantity = (value: string) => quantityFormatter.format(Number(value))
