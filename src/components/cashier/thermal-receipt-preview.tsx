'use client'

import { Modal } from '@/components/ui/modal'

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { flushSync } from 'react-dom'
import { receiptRequest, submitReceipt, type ReceiptRequest } from '@/lib/receipt-print'
import Image from 'next/image'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { formatCurrency, formatDateShort } from '@/lib/format'
import type { InvoiceRow } from '@/lib/staff-invoices'
import { receiptSettlementBreakdown } from '@/lib/receipt-settlement'
import { captureReceiptPrintTimestamp, formatReceiptPrintTime, receiptOrderTypeLabel } from '@/lib/receipt-display'

export type ThermalPaymentResult = {
  paid: string
  change: string
  method: string
}

type PaperWidth = '80mm' | '58mm'

const money = (value: number | string) => formatCurrency(Number(value))
export function ThermalReceiptPreview({ invoice, payment, request, onClose }: {
  invoice: InvoiceRow
  payment?: ThermalPaymentResult
  request?: ReceiptRequest
  onClose: () => void
}) {
  const [paperWidth, setPaperWidth] = useState<PaperWidth>('80mm')
  const logo = useRef<HTMLImageElement>(null)
  const [job, setJob] = useState(request)
  const [uncertain, setUncertain] = useState(false)
  const [printedAt, setPrintedAt] = useState<Date | null>(null)
  const isPrinting = !!job

  useEffect(() => {
    if (!job) return
    if (job.finished || job.submittedAt || job.invoiceId !== invoice.id) {
      setJob(undefined)
      return
    }
    const image = logo.current
    let frame = 0
    let dispose: (() => void) | undefined
    const ready = () => {
      clearTimeout(timer)
      image?.removeEventListener('load', ready)
      image?.removeEventListener('error', ready)
      frame = requestAnimationFrame(() => {
        flushSync(() => setPrintedAt(captureReceiptPrintTimestamp()))
        const target = image?.closest<HTMLElement>('[data-thermal-preview]')
        if (!target?.isConnected) {
          setJob(undefined)
          setUncertain(true)
          return
        }
        dispose = submitReceipt(job, target, (unknown) => {
          setUncertain(unknown)
          setJob(undefined)
        })
      })
    }
    const timer = window.setTimeout(ready, 1500)
    if (image?.complete) ready()
    else {
      image?.addEventListener('load', ready)
      image?.addEventListener('error', ready)
    }
    return () => {
      clearTimeout(timer)
      image?.removeEventListener('load', ready)
      image?.removeEventListener('error', ready)
      cancelAnimationFrame(frame)
      dispose?.()
    }
  }, [job, invoice.id])

  const settlement = receiptSettlementBreakdown(invoice, payment)
  const createdAt = new Date(invoice.createdAt)
  const notes = invoice.notes?.trim()
  const orderType = invoice.orderType ?? 'dine_in'
  const isDineIn = orderType.toLowerCase() === 'dine_in'

  return <Modal dismissible={!isPrinting} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-2 sm:p-4" dir="rtl" aria-labelledby="thermal-receipt-title" onClose={onClose}>
    <style>{`@media print {
      @page { margin: 0; }
      .no-print { display: none !important; }
      [data-thermal-receipt] { color: black !important; }
      [data-thermal-receipt] * { color: black !important; }
      .receipt-discount { color: black !important; }
    }`}</style>
    <Card data-thermal-receipt-shell className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b bg-card px-4 py-3">
        <div><h2 id="thermal-receipt-title" className="font-bold">معاينة الإيصال الحراري</h2><p className="text-xs text-muted-foreground">لن يتغير التحصيل أو حالة الفاتورة بالطباعة.</p></div>
        <Button variant="ghost" disabled={isPrinting} onClick={onClose} className="no-print">إغلاق</Button>
      </header>
      <div data-thermal-receipt-scroll className="overflow-y-auto bg-muted/30 p-4">
        <section
          data-thermal-preview
          style={{
            '--thermal-content-width': paperWidth === '80mm' ? '71.5mm' : '50mm',
          } as CSSProperties}
          className="thermal-receipt mx-auto w-full bg-white p-3 text-right text-black shadow-sm"
          dir="rtl"
        >
          <header className="receipt-brand border-b border-black pb-2 text-center">
            <Image ref={logo} src="/receipt-logo.png" alt="شعار سكون" width={1311} height={1200} priority className="receipt-logo mx-auto h-auto w-[30mm] max-w-full object-contain" />
            <p className="mt-1 text-sm font-bold">سكون - 01500379339</p>
          </header>
          <div className="py-2 text-xs">
            {invoice.items.map((item) => <div key={item.id} className="receipt-item grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 border-b border-dashed border-black/40 py-1.5">
              <div className="min-w-0 overflow-visible"><p className="whitespace-normal break-words text-[13px] font-bold leading-5">{item.variantLabel ? `${item.name} (${item.variantLabel})` : item.name}</p><p className="text-[11px]" dir="ltr">{item.quantity} × {money(item.unitPrice)}</p>{item.details?.length ? <p className="mt-0.5 whitespace-normal break-words text-[11px] leading-4">{item.details.join(' · ')}</p> : null}{item.notes?.trim() ? <p className="mt-0.5 whitespace-normal break-words text-[11px] leading-4">{item.notes.trim()}</p> : null}</div>
              <div className="self-start whitespace-nowrap pt-0.5 text-left" dir="ltr"><strong className="text-[12px]">{money(item.lineTotal)}</strong>{Number(item.discountAmount) > 0 ? <p className="mt-0.5 text-[10px] font-medium text-black receipt-discount">خصم الصنف -{money(item.discountAmount)}</p> : null}</div>
            </div>)}
          </div>
          <div className="receipt-summary space-y-1 border-t border-black pt-2 text-xs">
            <div className="flex justify-between gap-3"><span>الإجمالي قبل الخصم</span><strong dir="ltr">{money(settlement.subtotal)}</strong></div>
            {Number(settlement.itemDiscount) > 0 ? <div className="flex justify-between gap-3"><span>خصم الأصناف</span><span dir="ltr">-{money(settlement.itemDiscount)}</span></div> : null}
            {Number(settlement.generalDiscount) > 0 ? <div className="flex justify-between gap-3"><span>خصم عام{settlement.generalDiscountPercent !== null ? ` (${settlement.generalDiscountPercent}%)` : ''}</span><span dir="ltr">-{money(settlement.generalDiscount)}</span></div> : null}
            <div className="flex justify-between gap-3 border-t border-black pt-1 text-sm font-bold"><span>الإجمالي النهائي</span><strong dir="ltr">{money(settlement.finalTotal)}</strong></div>
            <div className="flex justify-between gap-3"><span>المدفوع</span><strong dir="ltr">{money(settlement.paid)}</strong></div>
            {Number(settlement.change) > 0 ? <div className="flex justify-between gap-3"><span>الباقي</span><strong dir="ltr">{money(settlement.change)}</strong></div> : null}
          </div>
          {notes ? <section className="receipt-notes mt-3 border-t border-black pt-2 text-xs"><h3 className="mb-1 font-bold">ملاحظات</h3><p className="whitespace-pre-wrap break-words leading-5">{notes}</p></section> : null}
          <section className="receipt-metadata mt-3 border-t border-black pt-2 text-xs" aria-label="بيانات الفاتورة">
            <MetadataRow label="الفرع" value={invoice.branch} />
            <MetadataRow label="رقم الفاتورة" value={invoice.number} ltr />
            <MetadataRow label="التاريخ" value={formatDateShort(createdAt)} />
            <MetadataRow label="الوقت" value={printedAt ? formatReceiptPrintTime(printedAt) : '—'} ltr />
            <MetadataRow label="نوع الطلب" value={receiptOrderTypeLabel(orderType)} />
            {isDineIn && invoice.table ? <MetadataRow label="الطاولة" value={invoice.table} /> : null}
            {invoice.cashier ? <MetadataRow label="الكاشير" value={invoice.cashier} /> : null}
            {settlement.method ? <MetadataRow label="طريقة الدفع" value={settlement.method} /> : null}
          </section>
          {invoice.status === 'cancelled' && invoice.cancelReason ? <p className="receipt-cancellation mt-3 border-t border-black pt-2 text-xs">سبب الإلغاء: {invoice.cancelReason}</p> : null}
          <footer className="mt-3 border-t border-black pt-2 text-center text-[11px]">شكرًا لزيارتكم</footer>
        </section>
      </div>
      <footer data-print-controls className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-card px-4 py-3 no-print">
        <label className="flex items-center gap-2 text-sm">عرض الورق
          <select disabled={isPrinting} value={paperWidth} onChange={(event) => setPaperWidth(event.target.value as PaperWidth)} className="rounded border bg-background px-2 py-1 text-sm"><option value="80mm">80 مم</option><option value="58mm">58 مم</option></select>
        </label>
        {uncertain && <p role="alert">تعذر تأكيد الطباعة. تحقق من الطابعة قبل إعادة المحاولة.</p>}
        <Button onClick={(event) => {
          if (event.detail > 1 || job) return
          setUncertain(false)
          setJob(receiptRequest(invoice.id, 'manual', request?.cashierId))
        }} disabled={isPrinting}>{isPrinting ? 'جارٍ الإرسال للطابعة…' : 'طباعة'}</Button>
      </footer>
    </Card>
  </Modal>
}

function MetadataRow({ label, value, ltr = false }: { label: string; value: string; ltr?: boolean }) {
  return <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 py-0.5"><span className="font-medium">{label}</span><bdi className="min-w-0 break-words text-left font-normal" dir={ltr ? 'ltr' : 'auto'}>{value}</bdi></div>
}
