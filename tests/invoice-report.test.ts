import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, strFromU8 } from 'fflate'
import {
  authorizeInvoiceReport,
  aggregateInvoices,
  reportRange,
  type ReportRow,
  type InvoiceReport,
} from '../src/lib/invoice-report'
import { printReport, workbook } from '../src/lib/invoice-report-export'
import type { StaffSession } from '../src/lib/session'

test('Cairo date presets use calendar days and exclusive DST boundaries', () => {
  const now = new Date('2026-12-16T23:10:00Z')
  const cases = {
    today: ['2026-12-17', '2026-12-17'],
    yesterday: ['2026-12-16', '2026-12-16'],
    week: ['2026-12-12', '2026-12-18'],
    lastWeek: ['2026-12-05', '2026-12-11'],
    month: ['2026-12-01', '2026-12-31'],
    lastMonth: ['2026-11-01', '2026-11-30'],
  }
  for (const [key, expected] of Object.entries(cases)) {
    const range = reportRange(key as keyof typeof cases, '', '', now)
    assert.deepEqual([range.from, range.to], expected)
  }
  for (const [day, hours] of [
    ['2026-04-24', 23],
    ['2026-10-29', 25],
  ] as const) {
    const { start, end } = reportRange('custom', day, day)
    assert.equal(end.getTime() - start.getTime(), hours * 3600000)
  }
  assert.throws(() => reportRange('custom', '2026-02-30', '2026-03-01'))
  assert.throws(() => reportRange('custom', '2026-02-28', '2026-02-01'))
})
test('role and branch gates are independent of output format', () => {
  for (const role of ['waiter', 'kitchen', 'manager', 'cashier']) {
    assert.throws(() => authorizeInvoiceReport({ role, branchId: '2' } as StaffSession, 'discount'))
    if (role !== 'cashier')
      assert.throws(() => authorizeInvoiceReport({ role, branchId: '2' } as StaffSession, 'paid'))
  }
  assert.throws(() => authorizeInvoiceReport({ role: 'cashier', branchId: null } as StaffSession, 'paid'))
})
const row = {
  number: '=1+1',
  id: '1',
  branch: 'A',
  table: '1',
  day: '2026-04-24',
  at: '2026-04-24T09:00:00Z',
  cashier: '<script>alert(1)</script>',
  gross: '1000.00',
  discount: '100.00',
  net: '900.00',
  tax: '0.00',
  total: '900.00',
  paid: '900.00',
  refund: '200.00',
  collected: '700.00',
  discounts: [{ scope: 'الفاتورة', amount: '100.00', type: 'نسبة', employee: 'A', reason: 'غير مسجل' }],
  payments: [
    { amount: '200.00', method: 'cash', refund: '0.00' },
    { amount: '700.00', method: 'instapay', refund: '200.00' },
  ],
  items: [],
  waste: null,
} as unknown as ReportRow
test('discount is counted once, split payment and partial refund reconcile', () => {
  const a = aggregateInvoices(false)
  a.add(row)
  const { summary, analysis } = a.finish()
  assert.equal(summary['إجمالي الخصومات المطبقة'], '100.00')
  assert.equal(summary['صافي المبيعات بعد الخصم'], '900.00')
  assert.equal(summary['صافي المبالغ المحصلة'], '700.00')
  assert.equal(summary['نسبة الخصومات إلى المبيعات %'], '10.00')
  assert.equal(analysis.filter((g) => g.group === 'الدفع').length, 2)
  assert.equal(analysis.find((g) => g.group === 'من طبق الخصم')?.key, 'A')
  const c = aggregateInvoices(true)
  c.add({ ...row, discount: null })
  assert.equal(c.finish().summary['تكلفة الهالك'], null)
  assert.equal(c.finish().summary['صافي المبالغ المحصلة'], undefined)
})
test('print escapes input, XLSX uses numeric money and inert strings on four RTL sheets', () => {
  const a = aggregateInvoices(false)
  a.add(row)
  const report = {
    ...a.finish(),
    title: 'الفواتير',
    basis: 'الدفع',
    rows: [row],
    generated: row.at,
    filters: { report: 'paid' },
    by: 'A',
    from: row.day,
    to: row.day,
  } as InvoiceReport
  const html = printReport(report)
  assert.match(html, /A4 landscape/)
  assert.match(html, /table-header-group/)
  assert.match(html, /700.00/)
  assert.doesNotMatch(html, /<script>alert|<nav/)
  const files = unzipSync(workbook(report))
  assert.match(strFromU8(files['xl/workbook.xml']), /تفاصيل المنتجات/)
  for (const sheet of [1, 4]) {
    const xml = strFromU8(files['xl/worksheets/sheet' + sheet + '.xml'])
    assert.match(xml, /صافي التحصيل/)
    assert.match(xml, /<v>500.00<\/v>/)
  }
  const xml = strFromU8(files['xl/worksheets/sheet2.xml'])
  assert.match(xml, /قيمة الخصم/)
  assert.match(xml, /<v>100.00<\/v>/)
  assert.match(xml, /=1\+1/)
  assert.doesNotMatch(xml, /<f[ >]/)
  for (let i = 1; i <= 4; i++) assert.match(strFromU8(files['xl/worksheets/sheet' + i + '.xml']), /rightToLeft="1"/)
})

test('unknown discounts cannot appear as zero in the summary or daily chart', () => {
  const report = aggregateInvoices(false)
  report.add(row)
  report.add({ ...row, discount: null, discounts: [] })
  const { summary, analysis } = report.finish()
  assert.equal(summary['إجمالي الخصومات المطبقة'], null)
  assert.equal(summary['مجموع الخصومات الموثقة فقط'], '100.00')
  const daily = analysis.find(g => g.group === 'التاريخ')!
  assert.equal(daily.net, null)
  assert.equal(daily.percent, null)
  assert.equal(daily.amount, null)
  assert.equal(analysis.find(g => g.key === 'instapay')?.collected, '1000.00')
})
