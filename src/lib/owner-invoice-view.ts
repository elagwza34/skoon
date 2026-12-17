/** Client-safe creation-date filtering and invoice face-value summaries. */
export type InvoiceTab = 'open' | 'paid' | 'cancelled' | 'deleted'
export type RangePreset = 'day' | 'week' | 'calendarWeek' | 'month' | 'custom' | 'all'
type InvoiceTimes = { fromTime?: string; toTime?: string }
export type InvoiceRange = { from: string; to: string; error: string | null } & InvoiceTimes
type ViewInvoice = { number: string; creator: string | null; createdAt: string; status: string; isArchived: boolean; total: string; remaining: string }
export type InvoiceDebtInfo = {
  debtorId: string
  debtorName: string
  amount: string
  paidAtAssignment: string
  assignedAt: string
  reason: string
}
const cairoCalendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' })
const cairoClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function cairoDateKey(value: Date | string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const parts = cairoCalendar.formatToParts(date)
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

export function resolveInvoiceRange(preset: RangePreset, from: string, to: string, now = new Date(), times: InvoiceTimes = {}): InvoiceRange {
  if (preset === 'all') return { from: '', to: '', error: null }
  if (preset === 'custom') {
    if (!validDate(from) || !validDate(to)) return { from, to, error: 'اختر تاريخ بداية ونهاية صالحين.' }
    if (from > to) return { from, to, error: 'تاريخ البداية يجب ألا يتجاوز تاريخ النهاية.' }
    if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 365 * 86_400_000) return { from, to, error: 'النطاق المخصص لا يتجاوز 366 يوماً. اختر كل التاريخ لعرض السجل كاملاً.' }
    const { fromTime = '', toTime = '' } = times
    const validTime = /^([01]\d|2[0-3]):[0-5]\d$/
    if ((fromTime && !validTime.test(fromTime)) || (toTime && !validTime.test(toTime))) {
      return { from, to, error: 'اختر وقت بداية ونهاية صالحين.' }
    }
    if (from === to && fromTime && toTime && fromTime > toTime) {
      return { from, to, error: 'وقت البداية يجب ألا يتجاوز وقت النهاية في نفس اليوم.' }
    }
    return { from, to, ...(fromTime ? { fromTime } : {}), ...(toTime ? { toTime } : {}), error: null }
  }
  const today = cairoDateKey(now)
  const start = new Date(`${today}T00:00:00Z`)
  if (preset === 'calendarWeek') start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 1) % 7))
  if (preset === 'week') start.setUTCDate(start.getUTCDate() - 6)
  if (preset === 'month') start.setUTCDate(1)
  return { from: start.toISOString().slice(0, 10), to: today, error: null }
}

export function invoiceMatchesRange(createdAt: string, range: InvoiceRange): boolean {
  if (range.error) return false
  const day = cairoDateKey(createdAt)
  if (!day || (range.from && day < range.from) || (range.to && day > range.to)) return false
  const start = day === range.from ? range.fromTime : undefined
  const end = day === range.to ? range.toTime : undefined
  if (!start && !end) return true
  const minute = cairoClock.format(new Date(createdAt))
  return (!start || minute >= start) && (!end || minute <= end)
}

function cents(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value)
  if (!match) throw new Error('Invalid invoice money')
  return (match[1] ? -1n : 1n) * (BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0')))
}
function decimal(value: bigint): string {
  const sign = value < 0n ? '-' : ''
  const absolute = value < 0n ? -value : value
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`
}

type InvoiceAmounts = Record<'subtotal' | 'discount' | 'tax' | 'total' | 'paid' | 'remaining', string> & { discountKnown?: boolean }

/** Sum only the displayed invoices. Completed payments can differ from face value. */
export function invoiceAmounts(rows: readonly InvoiceAmounts[]) {
  const sum = (field: keyof Omit<InvoiceAmounts, 'discountKnown'>) =>
    decimal(rows.reduce((amount, row) => amount + cents(row[field]), 0n))
  return {
    subtotal: sum('subtotal'),
    discount: rows.some(row => row.discountKnown === false) ? null : sum('discount'),
    tax: sum('tax'),
    total: sum('total'),
    paid: sum('paid'),
    remaining: sum('remaining'),
  }
}

export function groupInvoiceDebts<T extends ViewInvoice & { paid: string; debt?: InvoiceDebtInfo }>(invoices: T[], range: InvoiceRange) {
  type DebtRow = { invoice: T; debt: InvoiceDebtInfo; paid: string; remaining: string; status: 'open' | 'paid' | 'cancelled' | 'adjusted' }
  const groups = new Map<string, { debtorId: string; debtorName: string; amount: bigint; paid: bigint; remaining: bigint; invoices: DebtRow[] }>()
  for (const invoice of invoices) {
    const { debt } = invoice
    if (!debt || !invoiceMatchesRange(invoice.createdAt, range)) continue
    const amount = cents(debt.amount)
    const paidSinceAssignment = cents(invoice.paid) - cents(debt.paidAtAssignment)
    const paid = paidSinceAssignment < 0n ? 0n : paidSinceAssignment > amount ? amount : paidSinceAssignment
    const uncollected = amount - paid
    const due = cents(invoice.remaining)
    const cancelled = invoice.isArchived || invoice.status === 'cancelled'
    const remaining = cancelled ? 0n : due < uncollected ? due : uncollected
    const status = cancelled ? 'cancelled' : remaining > 0n ? 'open' : paid === amount ? 'paid' : 'adjusted'
    const group = groups.get(debt.debtorId) ?? { debtorId: debt.debtorId, debtorName: debt.debtorName, amount: 0n, paid: 0n, remaining: 0n, invoices: [] }
    group.amount += amount
    group.paid += paid
    group.remaining += remaining
    group.invoices.push({ invoice, debt, paid: decimal(paid), remaining: decimal(remaining), status })
    groups.set(debt.debtorId, group)
  }
  return [...groups.values()].sort((a, b) => a.remaining === b.remaining ? a.debtorName.localeCompare(b.debtorName, 'ar') : a.remaining > b.remaining ? -1 : 1)
    .map(group => ({ ...group, amount: decimal(group.amount), paid: decimal(group.paid), remaining: decimal(group.remaining) }))
}

export function invoiceBucket(invoice: Pick<ViewInvoice, 'status' | 'isArchived' | 'remaining'>): InvoiceTab {
  if (invoice.isArchived) return 'deleted'
  if (invoice.status === 'cancelled') return 'cancelled'
  return cents(invoice.remaining) <= 0n ? 'paid' : 'open'
}
export function invoiceView<T extends ViewInvoice>(invoices: T[], range: InvoiceRange, tab: InvoiceTab, query: string) {
  const totals = { open: 0n, paid: 0n, cancelled: 0n, deleted: 0n }
  const cards = { open: { count: 0, amount: '0.00' }, paid: { count: 0, amount: '0.00' }, cancelled: { count: 0, amount: '0.00' }, deleted: { count: 0, amount: '0.00' } }
  const rows: T[] = []
  if (range.error) return { rows, cards }
  const search = query.trim().toLowerCase()
  for (const invoice of invoices) {
    if (!invoiceMatchesRange(invoice.createdAt, range)) continue
    const bucket = invoiceBucket(invoice)
    cards[bucket].count++
    totals[bucket] += cents(bucket === 'open' ? invoice.remaining : invoice.total)
    if (bucket === tab && (!search || invoice.number.toLowerCase().includes(search) || (invoice.creator ?? '').toLowerCase().includes(search))) rows.push(invoice)
  }
  for (const bucket of Object.keys(cards) as InvoiceTab[]) cards[bucket].amount = decimal(totals[bucket])
  return { rows, cards }
}
