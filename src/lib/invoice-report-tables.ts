import type { InvoiceReport, ReportRow } from './invoice-report'

export const missing = 'غير متاح'
export const stages: Record<string, string> = {
  pending: 'بانتظار الموافقة',
  new: 'جديد',
  preparing: 'قيد التحضير',
  ready: 'جاهز',
  served: 'مقدم',
}
export const methods: Record<string, string> = {
  cash: 'نقدي',
  mobile_wallet: 'محفظة محمول',
  instapay: 'إنستا باي',
  card: 'بطاقة',
  online: 'أونلاين',
  electronic_wallet: 'محفظة إلكترونية',
  card_pos: 'نقطة بيع',
}
export const fields: Record<string, string> = {
  number: 'رقم الفاتورة أو الطلب',
  table: 'الطاولة',
  cashier: 'الكاشير أو المنفذ',
  waiter: 'الويتر',
  method: 'طريقة الدفع',
  reason: 'سبب الإلغاء',
  stage: 'الحالة السابقة',
  prepared: 'التحضير',
  discount: 'الخصم',
  refund: 'الاسترداد',
}
export const options: Record<string, Record<string, string>> = {
  stage: stages,
  method: methods,
  prepared: { yes: 'تم التحضير أو التقديم', no: 'قبل التحضير', served: 'تم التقديم' },
  discount: { yes: 'بخصم', no: 'بدون خصم' },
  refund: { none: 'بدون استرداد', partial: 'جزئي', full: 'كامل' },
}
export const dateText = (value?: string | null) =>
  value ? new Date(value).toLocaleString('sv-SE', { timeZone: 'Africa/Cairo' }) : missing
export function filterText(report: InvoiceReport) {
  return (
    Object.entries(report.filters)
      .filter(([key, v]) => fields[key] && v)
      .map(([key, v]) => fields[key] + ' ' + (options[key]?.[v] ?? v))
      .join(' · ') || 'الكل'
  )
}
export function invoiceTable(cancelled: boolean) {
  return [
    'رقم الفاتورة',
    'رقم الطلب',
    'الفرع',
    'التاريخ والوقت',
    'الطاولة',
    'الكاشير / المنفذ',
    'الويتر',
    'الإجمالي قبل الخصم',
    'قيمة الخصم',
    'الضريبة',
    'صافي الفاتورة',
    'الحالة',
    ...(cancelled
      ? ['المرحلة السابقة', 'سبب الإلغاء', 'تكلفة الهالك']
      : ['طريقة الدفع', 'الاسترداد', 'المرتجعات', 'صافي التحصيل']),
  ]
}
export function invoiceCells(r: ReportRow, cancelled: boolean) {
  return [
    r.number,
    r.id,
    r.branch,
    dateText(r.at),
    r.table,
    r.cashier,
    r.waiter,
    r.gross,
    r.discount,
    r.tax,
    r.total,
    r.status,
    ...(cancelled
      ? [stages[r.stage] ?? r.stage, r.reason, r.waste]
      : [r.payments.map((p) => methods[p.method] ?? p.method).join(' + '), r.refundStatus, r.refund, r.collected]),
  ]
}
export const analysisHeaders = [
  'التصنيف',
  'البيان',
  'العدد',
  'قبل الخصم',
  'الخصم أو الدفعة',
  'المتوسط',
  'نسبة الخصم %',
  'شامل الضريبة',
  'المرتجعات',
  'بعد الخصم',
  'صافي التحصيل',
  'تكلفة هالك الإلغاء',
]
export function analysisRows(report: InvoiceReport) {
  return report.analysis.map((g) => [
    g.group,
    g.group === 'الدفع' ? (methods[g.key] ?? g.key) : g.group === 'المرحلة' ? (stages[g.key] ?? g.key) : g.key,
    g.count,
    ['الدفع', 'نوع الخصم', 'سبب الخصم'].includes(g.group) ? null : g.gross,
    g.amount,
    g.average,
    g.group === 'التاريخ' ? g.percent : null,
    ['التاريخ', 'من طبق الخصم', 'المرحلة', 'المنفذ', 'الويتر', 'التقدم', 'سبب الإلغاء'].includes(g.group)
      ? g.total
      : null,
    ['الدفع', 'التاريخ'].includes(g.group) ? g.refund : null,
    g.net,
    g.collected,
    g.waste,
  ])
}
export const explanation =
  'بالجنيه المصري · توقيت القاهرة · نسبة الخصم من إجمالي الأصناف قبل الخصم والضريبة. المرتجعات تخص الفواتير المحددة حتى الآن، ولا تعني مرتجعات الفترة. لا يُقدّر الخصم المتبقي بعد الاسترداد.'
