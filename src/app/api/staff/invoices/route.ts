import { financialDayBoundary } from '@/lib/financial-calendar'
import { invoiceMatchesRange, resolveInvoiceRange } from '@/lib/owner-invoice-view'
import { NextResponse } from 'next/server'
import { getStaffSession } from '@/lib/session'
import { getCashierInvoices } from '@/lib/staff-invoices'

export const dynamic = 'force-dynamic'

function parseDate(value: string | null, endOfDay = false) { return value ? financialDayBoundary(value, endOfDay) : undefined }

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'نقدي',
  mobile_wallet: 'محفظة إلكترونية',
  instapay: 'إنستا باي',
}

const ORDER_TYPE_LABELS: Record<string, string> = {
  dine_in: 'داخل المطعم',
  takeaway: 'تيك أواي',
}

const INVOICE_STATUS_LABELS: Record<string, string> = {
  new: 'جديد',
  preparing: 'قيد التحضير',
  ready: 'جاهز',
  served: 'تم التقديم',
  cancelled: 'ملغى',
  paid: 'مدفوعة',
  settled: 'مسددة',
}

/** Paid-invoice export. The query is branch-scoped by getCashierInvoices; the client does not provide branch, totals, payment state, or collector data. */
export async function GET(request: Request) {
  const session = await getStaffSession()
  if (!session) return NextResponse.json({ error: 'غير مصرح', status: 401 }, { status: 401 })

  // Legacy CSV and historical reports share the session guard.
  if (!['owner','cashier','manager'].includes(session.role) || (session.role !== 'owner' && !session.branchId)) return NextResponse.json({ error: 'غير مصرح — الوصول للفواتير للكاشير فقط', status: 403 }, { status: 403 })
  const search = new URL(request.url).searchParams
  if (search.has('report') || search.has('detail') || search.has('receipt')) {
    const { invoiceReport, reportDetail, ReportError, authorizeInvoiceReport } = await import('@/lib/invoice-report')
    const headers = { 'cache-control': 'private, no-store' }
    try {
      authorizeInvoiceReport(session, search.get('report') ?? 'paid')
      if (search.has('detail')) return NextResponse.json(await reportDetail(session,search.get('detail')!),{headers})
      if (search.has('receipt')) {
        const id = search.get('receipt')!
        const detail = await reportDetail(session,id)
        if (detail.status !== 'مدفوعة') throw new ReportError('الفاتورة غير مدفوعة')
        return NextResponse.json((await getCashierInvoices(session,{orderId:BigInt(id)}))[0],{headers})
      }
      const result = await invoiceReport(session,search)
      if (result.filters.format === 'json') return NextResponse.json(result,{headers})
      const { workbook, printReport } = await import('@/lib/invoice-report-export')
      if (result.filters.format === 'print') return new Response(printReport(result),{headers:{...headers,'content-type':'text/html; charset=utf-8'}})
      const kind = {paid:'Paid_Invoices',cancelled:'Cancelled_Invoices',discount:'Discount_Report'}[result.filters.report]
      return new Response(new Uint8Array(workbook(result)),{headers:{...headers,
        'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition':'attachment; filename="SOKOON_'+kind+'_'+result.from+'_to_'+result.to+'.xlsx"'}})
    } catch (error) {
      return NextResponse.json({error:error instanceof ReportError ? error.message : 'تعذر استخراج التقرير. حاول بفترة أقصر.'},{status:error instanceof ReportError ? error.status : 500,headers})
    }
  }
  if (search.get('format') !== 'csv') return NextResponse.json({ error: 'تنسيق غير مدعوم', status: 400 }, { status: 400 })
  const fromDate = search.get('from')
  const toDate = search.get('to')
  const fromTime = search.get('fromTime') ?? ''
  const toTime = search.get('toTime') ?? ''
  const range = (fromDate && toDate) || fromTime || toTime
    ? resolveInvoiceRange('custom', fromDate ?? '', toDate ?? '', undefined, { fromTime, toTime })
    : null
  if (range?.error) return NextResponse.json({ error: range.error, status: 400 }, { status: 400 })
  let from: Date | undefined
  let to: Date | undefined
  try {
    from = parseDate(fromDate)
    to = parseDate(toDate, true)
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'نطاق تاريخ غير صحيح', status: 400 }, { status: 400 })
  }
  if (from && to && from > to) return NextResponse.json({ error: 'تاريخ البدء لا يمكن أن يكون بعد تاريخ الانتهاء', status: 400 }, { status: 400 })

  const invoices = await getCashierInvoices(session, { from, to })
  const rows = invoices.filter((invoice) => invoice.status !== 'cancelled' && !invoice.isArchived && Number(invoice.remaining) <= 0
    && (!range || invoiceMatchesRange(invoice.createdAt, range)))

  const headers = [
    'رقم الفاتورة',
    'الفرع',
    'التاريخ',
    'نوع الطلب',
    'الحالة',
    'الإجمالي',
    'المدفوع',
    'المتبقي',
    'طرق الدفع',
    'تم التحصيل بواسطة',
  ]

  const csvCell = (value: string | number) => {
    const text = String(value)
    if (/^-?\d+(\.\d+)?$/.test(text)) return text
    return `"${/^[\s]*[=+@-]/.test(text) ? "\u0027" : ""}${text.replace(/"/g, '""')}"`
  }

  const lines = [
    headers,
    ...rows.map((invoice) => [
      invoice.number,
      invoice.branch,
      invoice.createdAt,
      ORDER_TYPE_LABELS[invoice.orderType ?? 'dine_in'] ?? invoice.orderType,
      INVOICE_STATUS_LABELS[invoice.status] ?? invoice.status,
      Number(invoice.total),
      Number(invoice.paid),
      Number(invoice.remaining),
      invoice.payments.map((payment) => PAYMENT_METHOD_LABELS[payment.method] ?? payment.method).join(' | '),
      invoice.payments.map((payment) => payment.collector ?? '').filter(Boolean).join(' | '),
    ]),
  ]

  const csv = `\uFEFF${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`
  return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="paid-invoices-ar.csv"', 'cache-control': 'no-store' } })
}
