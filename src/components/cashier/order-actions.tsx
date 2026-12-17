'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import type { InvoiceRow } from '@/lib/staff-invoices'

const labels: Record<string, string> = {
  pending: 'بانتظار الموافقة',
  new: 'جديد',
  preparing: 'قيد التحضير',
  ready: 'جاهز',
  served: 'تم التقديم',
}

export function OrderActions({
  invoice,
  disabled,
  onDone,
}: {
  invoice: InvoiceRow
  disabled?: boolean
  onDone: (message: string) => void
}) {
  const router = useRouter()
  const [mode, setMode] = useState<'waiter' | 'status' | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sending = useRef(false)
  if ((!invoice.replacements && !invoice.managerCancellation) || !labels[invoice.status]) return null
  const waiters = (invoice.replacements ?? []).filter((w) => w.id !== invoice.waiterId)
  const changing = mode === 'waiter'
  function open(action: typeof mode) {
    setMode(action)
    setError('')
    setValue('')
  }
  async function submit() {
    if (sending.current || !mode) return
    sending.current = true
    setBusy(true)
    try {
      const action = changing
        ? { action: 'reassign', waiterId: value, previousWaiterId: invoice.waiterId }
        : { to: 'cancelled', reason: value.trim() }
      const response = await fetch('/api/staff/orders/' + invoice.id + '/' + mode, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...action, expectedUpdatedAt: invoice.updatedAt }),
      })
      if (!response.ok) {
        const body = await response.json()
        setError(
          /[ء-ي]/.test(body.error) ? body.error : 'تعذر تنفيذ العملية، يرجى تحديث البيانات والمحاولة مرة أخرى.',
        )
        return
      }
      open(null)
      onDone(changing ? 'تم تغيير الويتر بنجاح.' : 'تم إلغاء الطلب بنجاح.')
      router.refresh()
    } catch {
      setError('تعذر الاتصال بالخادم، يرجى التحقق من حالة الطلب.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap gap-2">
      {invoice.replacements && (
        <Button disabled={disabled || busy} variant="outline" onClick={() => open('waiter')}>
          تغيير الويتر
        </Button>
      )}
      <Button disabled={disabled || busy} variant="destructive" onClick={() => open('status')}>
        إلغاء الطلب
      </Button>
      {mode && (
        <Modal
          dismissible={!busy}
          onClose={() => open(null)}
          aria-label={changing ? 'تغيير الويتر' : 'إلغاء الطلب'}
          className="fixed inset-0 grid place-items-center bg-black/50 p-4"
        >
          <section className="w-full max-w-md space-y-4 rounded-xl bg-card p-5 text-foreground">
            <h2 className="text-lg font-bold">
              طلب {invoice.number} · الطاولة {invoice.table} · {labels[invoice.status]}
            </h2>
            <p>الويتر الحالي {invoice.waiter || 'غير محدد'}</p>
            {changing ? (
              <label className="block">
                اختر الويتر الجديد
                <select
                  className="mt-2 w-full rounded border bg-background p-2"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                >
                  <option value="">{waiters.length ? 'اختر الويتر' : 'لا يوجد ويتر آخر في وردية مفتوحة'}</option>
                  {waiters.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <p>
                  قبل الخصم {invoice.subtotal} · الخصم {invoice.discount} · المطلوب {invoice.total} ج.م
                </p>
                {(['preparing', 'ready', 'served'].includes(invoice.status) ||
                  invoice.items.some((i) => i.preparedQuantity || i.servedQuantity)) && (
                  <p className="rounded bg-amber-50 p-3 text-amber-950">
                    تم تحضير أو تقديم منتجات من هذا الطلب. سيتم تسجيل الأثر على المخزون والهالك وفقًا لقواعد النظام.
                  </p>
                )}
                <label className="block">
                  سبب الإلغاء (مطلوب)
                  <textarea
                    maxLength={255}
                    placeholder="مثال طلب العميل الإلغاء"
                    className="mt-2 w-full rounded border bg-background p-2"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="flex gap-2">
              <Button
                variant={changing ? 'primary' : 'destructive'}
                disabled={busy || value.trim().length < 3}
                onClick={submit}
              >
                {busy ? 'جارٍ الحفظ…' : changing ? 'تأكيد تغيير الويتر' : 'تأكيد إلغاء الطلب'}
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => open(null)}>
                إلغاء
              </Button>
            </div>
          </section>
        </Modal>
      )}
    </div>
  )
}
