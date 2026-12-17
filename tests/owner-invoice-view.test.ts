import test from 'node:test'
import assert from 'node:assert/strict'
import { cairoDateKey, groupInvoiceDebts, invoiceAmounts, invoiceMatchesRange, invoiceBucket, invoiceView, resolveInvoiceRange } from '../src/lib/owner-invoice-view'

const invoice = (overrides = {}) => ({ number: 'INV-1', creator: 'Ali', createdAt: '2026-11-15T23:00:00Z', status: 'open', isArchived: false, total: '100.10', remaining: '25.05', ...overrides })

test('finance invoice totals preserve cents and separate face value from payments and balances', () => {
  const a = { subtotal: '100.10', discount: '5.00', tax: '1.00', total: '96.10', paid: '80.00', remaining: '16.10' }
  const b = { subtotal: '10.20', discount: '0.10', tax: '0.20', total: '10.30', paid: '10.30', remaining: '0' }
  assert.deepEqual(invoiceAmounts([a, b]), {
    subtotal: '110.30', discount: '5.10', tax: '1.20', total: '106.40', paid: '90.30', remaining: '16.10',
  })
  assert.equal(invoiceAmounts([b]).total, '10.30')
  assert.equal(invoiceAmounts([a, { ...b, discountKnown: false }]).discount, null)
  assert.ok(Object.values(invoiceAmounts([])).every(amount => amount === '0.00'))
})

test('finance calendar week starts on Saturday in Cairo and includes the entire last selected day', () => {
  const now = new Date('2026-11-15T23:00:00Z')
  const week = resolveInvoiceRange('calendarWeek', '', '', now)
  assert.deepEqual(week, { from: '2026-11-14', to: '2026-11-16', error: null })
  assert.equal(invoiceMatchesRange('2026-11-13T21:59:59Z', week), false)
  assert.equal(invoiceMatchesRange('2026-11-13T22:00:00Z', week), true)
  assert.equal(invoiceMatchesRange('2026-11-16T21:59:59Z', week), true)
  assert.equal(invoiceMatchesRange('2026-11-16T22:00:00Z', week), false)
  assert.equal(resolveInvoiceRange('calendarWeek', '', '', new Date('2026-01-01T09:00Z')).from, '2025-12-27')
})

test('invoice debt report groups people by ID and distinguishes collection from cancellation', () => {
  const debt = { debtorId: '1', debtorName: 'Ali', amount: '100.10', paidAtAssignment: '30.00', assignedAt: '2026-11-16T09:00:00Z', reason: 'Fixture' }
  const invoices = [
    { ...invoice(), id: 'A', paid: '105.05', debt },
    { ...invoice({ status: 'cancelled' }), id: 'B', paid: '30.00', debt },
    { ...invoice(), id: 'C', paid: '130.10', remaining: '0.00', debt: { ...debt, debtorId: '2' } },
  ]
  const groups = groupInvoiceDebts(invoices, resolveInvoiceRange('all', '', ''))
  assert.equal(groups.length, 2)
  const first = groups.find(group => group.debtorId === '1')!
  assert.deepEqual([first.amount, first.paid, first.remaining], ['200.20', '75.05', '25.05'])
  assert.equal(first.invoices.find(row => row.invoice.id === 'B')?.status, 'cancelled')
  assert.equal(groups.find(group => group.debtorId === '2')?.remaining, '0.00')
})

test('Cairo creation dates and presets use inclusive calendar ranges', () => {
  const now = new Date('2026-11-15T23:00:00Z')
  assert.equal(cairoDateKey(now), '2026-11-16')
  assert.deepEqual(resolveInvoiceRange('day', '', '', now), { from: '2026-11-16', to: '2026-11-16', error: null })
  assert.equal(resolveInvoiceRange('week', '', '', now).from, '2026-11-10')
  assert.equal(resolveInvoiceRange('month', '', '', now).from, '2026-11-01')
  assert.deepEqual(resolveInvoiceRange('all', '', '', now), { from: '', to: '', error: null })
})

test('invalid custom dates and reversed ranges never produce data', () => {
  for (const [from, to] of [['2026-02-30', '2026-03-01'], ['2026-11-17', '2026-11-16'], ['', '2026-11-16']]) {
    const range = resolveInvoiceRange('custom', from, to)
    assert.ok(range.error)
    assert.equal(invoiceView([invoice()], range, 'open', '').rows.length, 0)
  }
})

test('custom ranges enforce the same 366-calendar-day limit as paid export', () => {
  assert.equal(resolveInvoiceRange('custom', '2025-01-01', '2026-01-01').error, null)
  assert.ok(resolveInvoiceRange('custom', '2025-01-01', '2026-01-02').error)
})

test('Cairo date and time range includes the whole ending minute across midnight', () => {
  const range = resolveInvoiceRange('custom', '2026-11-16', '2026-11-17', undefined, { fromTime: '23:30', toTime: '01:15' })
  const dates = ['2026-11-16T21:29:59Z', '2026-11-16T21:30:00Z', '2026-11-16T23:15:59.999Z', '2026-11-16T23:16:00Z']
  const result = invoiceView(dates.map(createdAt => invoice({ createdAt })), range, 'open', '')
  assert.deepEqual(result.rows.map(row => row.createdAt), dates.slice(1, 3))
  assert.equal(result.cards.open.count, 2)
})

test('time bounds are optional and invalid or reversed same-day times are rejected', () => {
  const day = '2026-11-16'
  const data = [invoice({ createdAt: '2026-11-15T22:05:00Z' }), invoice({ createdAt: '2026-11-16T21:59:59Z' })]
  const range = resolveInvoiceRange('custom', day, day, undefined, { toTime: '01:00' })
  assert.deepEqual(invoiceView(data, range, 'open', '').rows, data.slice(0, 1))
  assert.ok(resolveInvoiceRange('custom', day, day, undefined, { fromTime: '24:00' }).error)
  assert.ok(resolveInvoiceRange('custom', day, day, undefined, { fromTime: '18:00', toTime: '08:00' }).error)
})

test('exclusive archived/cancelled/settled/open buckets agree with displayed status', () => {
  assert.equal(invoiceBucket(invoice({ isArchived: true, status: 'cancelled' })), 'deleted')
  assert.equal(invoiceBucket(invoice({ status: 'cancelled', remaining: '0.00' })), 'cancelled')
  assert.equal(invoiceBucket(invoice({ status: 'completed', remaining: '0.00' })), 'paid')
  assert.equal(invoiceBucket(invoice()), 'open')
})

test('range filters cards and rows; search affects rows only; totals use exact cents', () => {
  const range = resolveInvoiceRange('custom', '2026-11-16', '2026-11-16')
  const data = [invoice(), invoice({ remaining: '0.00' }), invoice({ status: 'cancelled' }), invoice({ isArchived: true }), invoice({ createdAt: '2026-11-14T10:00:00Z' }), invoice({ number: 'INV-2', total: '0.20', remaining: '0.00' })]
  const result = invoiceView(data, range, 'paid', 'INV-2')
  assert.equal(result.rows.length, 1)
  assert.deepEqual(result.cards.paid, { count: 2, amount: '100.30' })
  assert.deepEqual(result.cards.open, { count: 1, amount: '25.05' })
  assert.deepEqual(result.cards.cancelled, { count: 1, amount: '100.10' })
  assert.deepEqual(result.cards.deleted, { count: 1, amount: '100.10' })
  assert.doesNotThrow(() => JSON.stringify(result))
})
