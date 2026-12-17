'use client'

import { InvoiceReports } from '@/components/reports/invoice-report'

import Link from 'next/link'
import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { invoiceAmounts, invoiceMatchesRange, resolveInvoiceRange, type RangePreset } from '@/lib/owner-invoice-view'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { StatCard } from '@/components/ui/stat'
import { formatCurrency, formatDateShort, formatNumber } from '@/lib/format'
import type { OwnerFinanceWorkspace } from '@/lib/staff-finance'

type Tab = 'discount' | 'overview' | 'open' | 'paid' | 'payments' | 'shifts' | 'float' | 'advances' | 'vat' | 'audit'
const tabs: { value: Tab; label: string }[] = [{ value: 'overview', label: 'نظرة مالية' }, { value: 'discount', label: 'تحليل الخصومات' }, { value: 'open', label: 'فواتير مفتوحة' }, { value: 'paid', label: 'فواتير مدفوعة' }, { value: 'payments', label: 'سجل المدفوعات' }, { value: 'shifts', label: 'ورديات الكاشير' }, { value: 'float', label: 'العهدة الثابتة' }, { value: 'advances', label: 'السلف والتسويات' }, { value: 'vat', label: 'ضريبة القيمة المضافة' }, { value: 'audit', label: 'سجل مالي' }]

const invoiceDate = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', year: 'numeric' })
const invoicePeriods: { value: RangePreset; label: string }[] = [
  { value: 'all', label: 'كل الفترات' },
  { value: 'day', label: 'اليوم' },
  { value: 'calendarWeek', label: 'الأسبوع الحالي' },
  { value: 'week', label: 'آخر ٧ أيام' },
  { value: 'month', label: 'الشهر الحالي' },
  { value: 'custom', label: 'فترة مخصصة' },
]

export function OwnerFinanceBoard({ data }: { data: OwnerFinanceWorkspace }) {
  const [tab, setTab] = useState<Tab>('overview'); const [query, setQuery] = useState(''); const q = query.trim().toLowerCase()
  const [period, setPeriod] = useState<RangePreset>('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const range = useMemo(() => resolveInvoiceRange(period, from, to), [period, from, to])
  const rows = useMemo(() => {
    if ((tab !== 'open' && tab !== 'paid') || range.error) return []
    return data.invoices.filter((row) => {
      const remaining = Number(row.remaining)
      if (row.status === 'cancelled' || !(tab === 'open' ? remaining > 0 : remaining <= 0)) return false
      if (q && ![row.number, row.branch, row.table].some(value => value.toLowerCase().includes(q))) return false
      return period === 'all' || invoiceMatchesRange(row.createdAt, range)
    })
  }, [data.invoices, tab, q, period, range])
  return <main dir="rtl" className="min-h-dvh bg-background p-3 sm:p-5"><div className="mx-auto flex max-w-[1600px] flex-col gap-4"><header className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4"><div><h1 className="text-xl font-bold">الإدارة المالية</h1><p className="mt-1 text-sm text-muted-foreground">رقابة المالك للقراءة فقط؛ لا تتضمن تحصيل أو استرداد أو تعديل قيود.</p></div><Link className="rounded-md border px-3 py-2 text-sm" href="/reports?tab=vat">تقرير VAT التفصيلي</Link></header><Segmented options={tabs} value={tab} onChange={setTab} ariaLabel="تبويبات الإدارة المالية" className="w-full justify-start overflow-x-auto" />
    {tab === 'discount' && <InvoiceReports kind="discount" />}
    {tab === 'overview' ? <Overview data={data} /> : null}
    {(tab === 'open' || tab === 'paid') && <section className="min-w-0 space-y-3">
      <div className="space-y-3 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">تاريخ إنشاء الفاتورة</span>
          <Segmented options={invoicePeriods} value={period} onChange={setPeriod} ariaLabel="فترة الفواتير" />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {period === 'custom' && <>
            <label className="min-w-0 flex-1 space-y-1 text-sm">من تاريخ
              <Input type="date" value={from} onChange={event => setFrom(event.target.value)} />
            </label>
            <label className="min-w-0 flex-1 space-y-1 text-sm">إلى تاريخ
              <Input type="date" value={to} onChange={event => setTo(event.target.value)} />
            </label>
          </>}
          <div className="w-full min-w-0 md:flex-[2]">
            <Input icon="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="ابحث برقم الفاتورة أو الفرع أو الطاولة" />
          </div>
        </div>
        <div role="status" className="text-sm text-muted-foreground">
          {range.error ?? <>
            {range.from && <p className="mb-2">من <bdi>{range.from}</bdi> إلى <bdi>{range.to}</bdi> بتوقيت القاهرة</p>}
            <InvoiceTotals rows={rows} tab={tab} />
          </>}
        </div>
      </div>
      {!range.error && <InvoiceTable rows={rows} />}
    </section>}
    {tab === 'payments' ? <Payments rows={data.payments} /> : null}
    {tab === 'shifts' ? <Shifts rows={data.shifts} /> : null}
    {tab === 'float' ? <FloatSummary data={data} /> : null}
    {tab === 'advances' ? <Advances data={data} /> : null}
    {tab === 'vat' ? <VatSummary data={data} /> : null}
    {tab === 'audit' ? <Audit data={data} /> : null}
  </div></main>
}

function InvoiceTotals({ rows, tab }: { rows: OwnerFinanceWorkspace['invoices']; tab: 'open' | 'paid' }) {
  const amounts = useMemo(() => invoiceAmounts(rows), [rows])
  const details = [
    ['قبل الخصم', amounts.subtotal],
    ['الخصومات', amounts.discount],
    ['الضريبة', amounts.tax],
    ['المحصّل', amounts.paid],
    ['المتبقي', amounts.remaining],
  ] as const
  return <div className="rounded-lg border bg-muted/30 p-3">
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
      <span className="font-medium text-foreground">عدد الفواتير: {formatNumber(rows.length)}</span>
      <span>{tab === 'paid' ? 'إجمالي الفواتير المدفوعة' : 'إجمالي الفواتير المفتوحة'}{' '}
        <strong className="text-lg tabular-nums text-primary">{formatCurrency(Number(amounts.total))}</strong>
      </span>
    </div>
    <dl className="mt-2 grid grid-cols-2 gap-3 border-t pt-2 sm:grid-cols-3 lg:grid-cols-5">
      {details.map(([label, amount]) => <div key={label}>
        <dt>{label}</dt>
        <dd className="break-words font-semibold tabular-nums text-foreground">
          {amount === null ? 'غير متاح' : formatCurrency(Number(amount))}
        </dd>
      </div>)}
    </dl>
  </div>
}

function Overview({ data }: { data: OwnerFinanceWorkspace }) { const s = data.summary; return <><section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5"><StatCard label="الإيراد المحصل" value={formatCurrency(s.collected)} icon="reports" hint="دفعات مكتملة فقط" /><StatCard label="المسترد" value={formatCurrency(s.refunded)} icon="trendingDown" hint="منفصل عن المحصل" /><StatCard label="صافي المحصل" value={formatCurrency(s.netCollected)} icon="trendingUp" hint="محصل ناقص مسترد" /><StatCard label="فواتير مفتوحة" value={formatNumber(s.openInvoices)} icon="orders" hint={`متبقي ${formatCurrency(s.outstanding)}`} /><StatCard label="فواتير مدفوعة" value={formatNumber(s.paidInvoices)} icon="pos" hint={`${formatNumber(s.completedPayments)} دفعات مكتملة`} /><StatCard label="العهدة المتاحة" value={formatCurrency(Number(data.float.available))} icon="pos" hint="من سجل العهدة" /><StatCard label="سلف تشغيلية معلقة" value={formatCurrency(Number(data.float.outstanding))} icon="shifts" hint="منفصلة عن الرواتب" /><StatCard label="صافي VAT للفواتير المؤهلة" value={formatCurrency(data.vat.netCollectedVat)} icon="reports" hint={`${data.vat.excluded.length} مستبعد دون تقدير`} /></section><Card><CardHeader><CardTitle>تنبيه الدقة المحاسبية</CardTitle></CardHeader><CardContent className="text-sm text-muted-foreground">الإيراد المحصل لا يعتمد على إجمالي الطلبات. VAT المعروض يخص الفواتير المؤهلة فقط، وتظهر الفواتير ذات الدفعات الجزئية أو المتعددة كمستبعدة في التقرير التفصيلي.</CardContent></Card></> }
function InvoiceTable({ rows }: { rows: OwnerFinanceWorkspace['invoices'] }) { const [selected, setSelected] = useState<string | null>(null); const invoice = rows.find((row) => row.id === selected) ?? null; return <><Card><CardContent className="overflow-x-auto p-0"><table className="w-full min-w-[850px] text-right text-sm"><thead className="border-b text-muted-foreground"><tr><th className="p-3">الفاتورة</th><th>الفرع/الطاولة</th><th>التاريخ</th><th>قبل الخصم</th><th>قيمة الخصم</th><th>الإجمالي</th><th>المحصل</th><th>المتبقي</th><th>الحالة</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} onClick={() => setSelected(row.id)} className="cursor-pointer border-b hover:bg-muted/40"><td className="p-3 font-medium">{row.number}</td><td>{row.branch} · {row.table}</td><td>{invoiceDate.format(new Date(row.createdAt))}</td><td>{row.subtotal}</td><td className="font-bold">{row.discountKnown === false ? 'غير متاح' : row.discount}</td><td>{formatCurrency(Number(row.total))}</td><td>{formatCurrency(Number(row.paid))}</td><td>{formatCurrency(Number(row.remaining))}</td><td><Badge tone={Number(row.remaining) > 0 ? 'warning' : 'success'}>{row.paymentStatus}</Badge></td></tr>)}</tbody></table>{rows.length === 0 ? <EmptyState icon="orders" title="لا توجد فواتير" description="لا توجد فواتير ضمن التصفية الحالية." /> : null}</CardContent></Card>{invoice ? <Card><CardHeader><CardTitle>تفاصيل {invoice.number}</CardTitle></CardHeader><CardContent className="space-y-3 text-sm"><div className="grid gap-2 sm:grid-cols-4"><span>قبل الضريبة: {formatCurrency(Number(invoice.subtotal))}</span><span>الخصم: {formatCurrency(Number(invoice.discount))}</span><span>VAT: {formatCurrency(Number(invoice.tax))}</span><b>الإجمالي: {formatCurrency(Number(invoice.total))}</b></div><ul className="divide-y">{invoice.items.map((item) => <li key={item.id} className="flex justify-between py-2"><span>{item.name} × {item.quantity}</span><span>{formatCurrency(Number(item.unitPrice))} · {formatCurrency(Number(item.lineTotal))}</span></li>)}</ul><div className="border-t pt-2"><b>المدفوعات</b>{invoice.payments.length ? invoice.payments.map((payment) => <p key={payment.id}>{payment.method} · {formatCurrency(Number(payment.amount))} · {formatDateShort(new Date(payment.createdAt))}</p>) : <p className="text-muted-foreground">لا توجد دفعات مكتملة.</p>}</div></CardContent></Card> : null}</> }
function Payments({ rows }: { rows: OwnerFinanceWorkspace['payments'] }) { return <Card><CardHeader><CardTitle>سجل المدفوعات</CardTitle></CardHeader><CardContent className="overflow-x-auto">{rows.length ? <table className="w-full min-w-[700px] text-right text-sm"><thead className="border-b text-muted-foreground"><tr><th>الطلب</th><th>الفرع</th><th>المبلغ</th><th>الطريقة</th><th>الحالة</th><th>الكاشير</th><th>التاريخ</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} className="border-b"><td>{row.orderNumber}</td><td>{row.branch}</td><td>{formatCurrency(row.amount)}</td><td>{row.method}</td><td><Badge tone={row.status === 'completed' ? 'success' : row.status === 'refunded' ? 'destructive' : 'muted'}>{row.status}</Badge></td><td>{row.cashier ?? '—'}</td><td>{formatDateShort(new Date(row.createdAt))}</td></tr>)}</tbody></table> : <EmptyState icon="pos" title="لا توجد مدفوعات" description="لا توجد سجلات ضمن التصفية." />}</CardContent></Card> }
function Shifts({ rows }: { rows: OwnerFinanceWorkspace['shifts'] }) { return <Card><CardHeader><CardTitle>ورديات الكاشير والتسليم</CardTitle></CardHeader><CardContent className="overflow-x-auto">{rows.length ? <table className="w-full min-w-[850px] text-right text-sm"><thead className="border-b text-muted-foreground"><tr><th>الفرع</th><th>الكاشير</th><th>الفتح</th><th>الإغلاق</th><th>المتوقع</th><th>المعدود</th><th>الفرق</th><th>التسليم</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} className="border-b"><td>{row.branch}</td><td>{row.cashier ?? '—'}</td><td>{formatDateShort(new Date(row.openedAt))}</td><td>{row.closedAt ? formatDateShort(new Date(row.closedAt)) : '—'}</td><td>{formatCurrency(row.expectedCash)}</td><td>{formatCurrency(row.closingCash)}</td><td>{formatCurrency(row.difference)}</td><td>{row.handoverTo ?? '—'}</td></tr>)}</tbody></table> : <EmptyState icon="shifts" title="لا توجد ورديات" description="لا توجد ورديات ضمن النطاق." />}</CardContent></Card> }
function FloatSummary({ data }: { data: OwnerFinanceWorkspace }) { return <Card><CardHeader><CardTitle>العهدة الثابتة</CardTitle></CardHeader><CardContent className="grid gap-3 sm:grid-cols-3"><p>الأساس: <b>{formatCurrency(Number(data.float.baseline))}</b></p><p>المتاح: <b>{formatCurrency(Number(data.float.available))}</b></p><p>غير مخصص: <b>{formatCurrency(Number(data.float.unallocatedReturns))}</b></p><Link href="/fixed-float" className="text-primary hover:underline">عرض دفتر العهدة للقراءة حسب الصلاحية</Link></CardContent></Card> }
function Advances({ data }: { data: OwnerFinanceWorkspace }) { return <Card><CardHeader><CardTitle>السلف والتسويات التشغيلية</CardTitle></CardHeader><CardContent>{data.float.advanceDetails.length ? <ul className="divide-y text-sm">{data.float.advanceDetails.map((row) => <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2"><span>{row.cashier} · {row.reason}</span><span>المتبقي {formatCurrency(Number(row.outstanding))}</span></li>)}</ul> : <EmptyState icon="pos" title="لا توجد سلف تشغيلية" description="السلف التشغيلية منفصلة عن سلف الرواتب." />}</CardContent></Card> }
function VatSummary({ data }: { data: OwnerFinanceWorkspace }) { return <Card><CardHeader><CardTitle>ضريبة القيمة المضافة</CardTitle></CardHeader><CardContent className="space-y-3 text-sm"><p>صافي VAT للفواتير المؤهلة: <b>{formatCurrency(data.vat.netCollectedVat)}</b></p><p>الفواتير المستبعدة: <b>{data.vat.excluded.length}</b> — لا يوجد توزيع ضريبي موثوق لدفعاتها.</p><Link href="/reports?tab=vat" className="text-primary hover:underline">فتح التقرير والتصدير CSV</Link></CardContent></Card> }
function Audit({ data }: { data: OwnerFinanceWorkspace }) { return <Card><CardHeader><CardTitle>سجل مالي مدعوم</CardTitle></CardHeader><CardContent>{data.float.movements.length ? <ul className="divide-y text-sm">{data.float.movements.slice(0, 50).map((row) => <li key={row.id} className="py-2">{formatDateShort(new Date(row.occurredAt))} · {row.type} · {formatCurrency(Number(row.amount))} · {row.reason}</li>)}</ul> : <EmptyState icon="reports" title="لا توجد حركات مسجلة" description="يعرض هذا التبويب حركات دفتر العهدة المتاحة فقط." />}</CardContent></Card> }
