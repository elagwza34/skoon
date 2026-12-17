'use client'

import { useEffect, useRef, useState } from 'react'
import type { InvoiceReport, ReportRow } from '@/lib/invoice-report'
import {
  analysisHeaders,
  analysisRows,
  dateText,
  explanation,
  fields,
  filterText,
  invoiceCells,
  invoiceTable,
  methods,
  missing,
  options,
  stages,
} from '@/lib/invoice-report-tables'
import type { InvoiceRow } from '@/lib/staff-invoices'
import { logReceipt, receiptRequest, type ReceiptRequest } from '@/lib/receipt-print'
import { ThermalReceiptPreview } from '@/components/cashier/thermal-receipt-preview'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'

const endpoint = '/api/staff/invoices?'
const input = 'block w-full rounded-lg border bg-background p-2 text-sm'
const presets = {
  today: 'اليوم',
  yesterday: 'أمس',
  week: 'الأسبوع الحالي',
  lastWeek: 'الأسبوع السابق',
  month: 'الشهر الحالي',
  lastMonth: 'الشهر السابق',
  custom: 'فترة مخصصة',
}
const failure = 'تعذر استخراج التقرير. يرجى المحاولة مرة أخرى.'
type Kind = InvoiceReport['filters']['report']

export function HistoricalDetails({ id, row }: { id?: string; row?: ReportRow }) {
  const [data, setData] = useState(row)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    fetch(endpoint + 'detail=' + id, { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw Error()
        return r.json()
      })
      .then(setData)
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [id])
  if (!data) return <p role="status">{error ? failure : 'جارٍ تحميل التفاصيل…'}</p>
  return (
    <section className="space-y-3 text-sm" dir="rtl">
      <h2 className="text-lg font-bold">
        فاتورة {data.number} · طلب {data.id} · {data.status}
      </h2>
      <p>
        {data.branch} · الطاولة {data.table} · الويتر {data.waiter} · الكاشير / المنفذ {data.cashier}
      </p>
      <p>
        الإنشاء {dateText(data.created)} · وردية الطلب {data.shift} · يوم{' '}
        {data.status === 'ملغاة' ? 'الإلغاء' : 'الدفع'} بالقاهرة {data.day}
      </p>
      <div className="divide-y">
        {data.items.map((i, n) => (
          <p key={n} className="py-2">
            {i.name} {i.variant} · {i.quantity} × {i.unit} = {i.gross} · خصم الصنف {i.discount ?? missing} · الصافي{' '}
            {i.net}
          </p>
        ))}
      </div>
      <h3 className="font-bold">تفاصيل الخصومات</h3>
      <p>خصومات الأصناف {data.itemDiscount ?? missing} · خصم الفاتورة {data.invoiceDiscount ?? missing}</p>
      {data.discounts.map((d, n) => (
        <p key={n}>
          {d.scope} · {d.type} {d.value}
          {d.type === 'نسبة' ? '%' : ''} · المطبق {d.amount} ج.م · الموظف {d.employee} · {dateText(d.at)} · السبب{' '}
          {d.reason}
        </p>
      ))}
      <p>
        قبل الخصم {data.gross} · إجمالي الخصم {data.discount ?? missing} · بعد الخصم {data.net ?? missing} · الضريبة{' '}
        {data.tax} · الإجمالي {data.total} ج.م
      </p>
      <p>
        المدفوع {data.paid} · {data.status !== 'ملغاة' && 'المتبقي ' + data.outstanding} · المرتجعات {data.refund} ·
        صافي التحصيل {data.collected} ج.م
      </p>
      {data.payments.map((p, n) => (
        <p key={n}>
          {methods[p.method] ?? p.method} · {p.amount} · {p.cashier} · {dateText(p.at)} · وردية {p.shift} ·{' '}
          {p.reference}
        </p>
      ))}
      {data.refunds.map((r, n) => (
        <p key={n}>
          استرداد {r.amount} · {r.status} · {dateText(r.at)}
        </p>
      ))}
      {data.status === 'ملغاة' && (
        <p>
          الإلغاء {dateText(data.at)} · {stages[data.stage] ?? data.stage} · {data.reason} · تكلفة الهالك{' '}
          {data.waste ?? missing}
        </p>
      )}
      {data.history.map((h, n) => (
        <p key={n}>
          إسناد {dateText(h.at)} · {h.text}
        </p>
      ))}
      <p>{data.references.join(' · ')}</p>
    </section>
  )
}

function Distribution({ report, label }: { report: InvoiceReport; label: string }) {
  const groups = report.analysis.filter((g) => g.group === label)
  const high = groups.reduce((v, g) => Math.max(v, Number(g.amount), label === 'التاريخ' ? Number(g.gross) : 0), 1)
  return (
    <section className="max-h-60 space-y-2 overflow-auto rounded-lg border p-3">
      <h3 className="font-bold">{label === 'التاريخ' ? 'الاتجاه اليومي للخصم والمبيعات' : label}</h3>
      {groups.map((g) => (
        <div key={g.key} className="text-xs">
          {g.key} · الخصم {g.amount ?? missing}
          {g.amount !== null && <meter aria-label="الخصم" className="block w-full" max={high} value={Number(g.amount)} />}
          {label === 'التاريخ' && (
            <>
              قبل الخصم {g.gross} · بعد الخصم {g.net ?? missing}
              <progress aria-label="قبل الخصم" className="block w-full" max={high} value={Number(g.gross)} />
              {g.net !== null && <progress
                aria-label="بعد الخصم"
                className="block w-full"
                max={Math.max(high, Number(g.net))}
                value={Number(g.net)}
              />}
            </>
          )}
        </div>
      ))}
    </section>
  )
}

export function InvoiceReports({ kind, thermal = false, cashierId }: { cashierId?: string; kind: Kind; thermal?: boolean }) {
  const cancelled = kind === 'cancelled'
  const [preset, setPreset] = useState('today')
  const [query, setQuery] = useState('preset=today')
  const [page, setPage] = useState(1)
  const [report, setReport] = useState<InvoiceReport>()
  const [detail, setDetail] = useState<ReportRow>()
  const [receipt, setReceipt] = useState<{ invoice: InvoiceRow; request: ReceiptRequest }>()
  const pending = useRef<{ request: ReceiptRequest; controller: AbortController } | null>(null)
  useEffect(() => () => {
    pending.current?.controller.abort()
    pending.current = null
  }, [])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, reload] = useState(0)
  const url = endpoint + 'report=' + kind + '&' + query
  useEffect(() => {
    const controller = new AbortController()
    setReport(undefined)
    setError('')
    fetch(url + '&page=' + page, { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json()
        if (!controller.signal.aborted) {
          if (response.ok) setReport(data)
          else setError(data.error || failure)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(failure)
      })
    return () => controller.abort()
  }, [url, page, revision])
  function apply(params: URLSearchParams) {
    setPage(1)
    setQuery(params.toString())
    reload((v) => v + 1)
  }
  async function reprint(id: string) {
    const previous = pending.current?.request ?? receipt?.request
    if (previous) return logReceipt(previous, 'duplicate-suppressed')
    const request = receiptRequest(id, 'paid-list', cashierId)
    const controller = new AbortController()
    pending.current = { request, controller }
    const timer = window.setTimeout(() => controller.abort(), 15000)
    setBusy(true)
    setError('')
    try {
      const response = await fetch(endpoint + 'receipt=' + encodeURIComponent(id), {
        signal: controller.signal, cache: 'no-store',
      })
      const invoice = await response.json()
      if (!response.ok || invoice.id !== id || controller.signal.aborted) throw Error()
      setReceipt({ invoice, request })
    } catch {
      logReceipt(request, pending.current ? 'fetch-failed' : 'cancelled')
      if (pending.current) setError(failure)
    } finally {
      clearTimeout(timer)
      pending.current = null
      setBusy(false)
    }
  }
  async function download() {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(url + '&format=xlsx')
      if (!response.ok) {
        setError((await response.json()).error || failure)
        return
      }
      const a = document.createElement('a')
      a.href = URL.createObjectURL(await response.blob())
      a.download =
        response.headers.get('content-disposition')?.split('filename="')[1]?.split('"')[0] ?? 'SOKOON.xlsx'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 30000)
    } catch {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section dir="rtl" className="min-w-0 space-y-4 rounded-xl border bg-card p-4 text-sm">
      <h2 className="text-xl font-bold">
        {cancelled ? 'الفواتير الملغية' : kind === 'paid' ? 'الفواتير المدفوعة' : 'تحليل الخصومات'}
      </h2>
      <form
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault()
          const params = new URLSearchParams()
          new FormData(e.currentTarget).forEach((v, k) => {
            if (v) params.set(k, String(v))
          })
          apply(params)
        }}
        onReset={() => {
          setPreset('today')
          apply(new URLSearchParams('preset=today'))
        }}
      >
        <label>
          الفترة
          <select className={input} name="preset" value={preset} onChange={(e) => setPreset(e.target.value)}>
            {Object.entries(presets).map(([v, k]) => (
              <option key={v} value={v}>
                {k}
              </option>
            ))}
          </select>
        </label>
        {preset === 'custom' && (
          <>
            <label>
              من تاريخ
              <input required name="from" className={input} type="date" />
            </label>
            <label>
              إلى تاريخ
              <input required name="to" className={input} type="date" />
            </label>
          </>
        )}
        {[
          'number',
          'table',
          'cashier',
          'waiter',
          'discount',
          ...(cancelled ? ['reason', 'stage', 'prepared'] : ['method', 'refund']),
        ].map((k) => (
          <label key={k}>
            {fields[k]}
            {options[k] ? (
              <select className={input} name={k}>
                <option value="">الكل</option>
                {Object.entries(options[k]).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            ) : (
              <input name={k} maxLength={100} className={input} />
            )}
          </label>
        ))}
        <div className="flex flex-wrap items-end gap-2">
          <Button type="submit">بحث وتطبيق</Button>
          <Button type="reset" variant="outline">
            إعادة ضبط
          </Button>
        </div>
      </form>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {!report && !error && <p role="status">جارٍ تحميل التقرير…</p>}
      {report && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <strong>
              {report.basis} · {report.from} — {report.to} · {filterText(report)}
            </strong>
            <Button disabled={busy} variant="outline" onClick={() => download()}>
              استخراج Excel
            </Button>
            <Button variant="outline" onClick={() => window.open(url + '&format=print', '_blank', 'noopener')}>
              طباعة التقرير
            </Button>
          </div>
          <p className="text-muted-foreground">
            {cancelled ? 'قيم اسمية بالجنيه المصري، خارج المبيعات. توقيت القاهرة.' : explanation}
          </p>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {Object.entries(report.summary).map(([k, v]) => (
              <div key={k} className="rounded-lg border p-3">
                <p>{k}</p>
                <strong className="text-lg tabular-nums">{v ?? missing}</strong>
              </div>
            ))}
          </div>
          {!report.count ? (
            <p>لا توجد فواتير خلال الفترة المحددة.</p>
          ) : (
            <>
              {kind === 'discount' && (
                <div className="grid gap-3 lg:grid-cols-3">
                  {['التاريخ', 'من طبق الخصم', 'نوع الخصم'].map((label) => (
                    <Distribution key={label} label={label} report={report} />
                  ))}
                </div>
              )}
              <div className="overflow-auto">
                <table className="w-full whitespace-nowrap text-right">
                  <thead>
                    <tr>
                      {invoiceTable(cancelled).map((k) => (
                        <th className="p-2" key={k}>
                          {k}
                        </th>
                      ))}
                      <th>الإجراءات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r) => (
                      <tr key={r.id} className="border-t">
                        {invoiceCells(r, cancelled).map((v, n) => (
                          <td key={n} className={n === 8 ? 'p-2 font-bold text-primary' : 'p-2'}>
                            {v ?? missing}
                          </td>
                        ))}
                        <td>
                          <Button size="sm" onClick={() => setDetail(r)}>
                            التفاصيل
                          </Button>
                          {thermal && (
                            <Button size="sm" disabled={busy || !!receipt} variant="outline" onClick={() => reprint(r.id)}>
                              إيصال
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center gap-3">
                <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
                  السابق
                </Button>
                {page} / {Math.ceil(report.count / report.pageSize)}
                <Button
                  variant="outline"
                  disabled={page * report.pageSize >= report.count}
                  onClick={() => setPage(page + 1)}
                >
                  التالي
                </Button>
              </div>
              {!!report.highest.length && (
                <div className="flex flex-wrap items-center gap-2">
                  أعلى الخصومات{' '}
                  {report.highest.map((r) => (
                    <Button size="sm" variant="outline" key={r.id} onClick={() => setDetail(r)}>
                      {r.number} · {r.discount}
                    </Button>
                  ))}
                </div>
              )}
              <details>
                <summary className="cursor-pointer font-bold">التحليلات والتوزيع</summary>
                <div className="max-h-96 overflow-auto">
                  <table className="w-full whitespace-nowrap text-right">
                    <thead>
                      <tr>
                        {analysisHeaders.map((k) => (
                          <th key={k} className="p-2">
                            {k}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {analysisRows(report).map((row, i) => (
                        <tr className="border-t" key={i}>
                          {row.map((v, n) => (
                            <td key={n} className="p-2">
                              {v ?? '—'}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          )}
        </>
      )}
      {detail && (
        <Modal
          aria-label="تفاصيل الفاتورة"
          onClose={() => setDetail(undefined)}
          className="fixed inset-0 grid place-items-center bg-black/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-auto rounded-xl bg-card p-5">
            <Button variant="outline" onClick={() => setDetail(undefined)}>
              إغلاق
            </Button>
            <HistoricalDetails row={detail} />
          </div>
        </Modal>
      )}
      {receipt && <ThermalReceiptPreview invoice={receipt.invoice} request={receipt.request} onClose={() => setReceipt(undefined)} />}
    </section>
  )
}
