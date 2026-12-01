'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { addManualCustomer, submitOccasionRequest } from '@/lib/customer-actions'

export function CustomerContactForm({ booking = false }: { booking?: boolean }) {
  const [result, setResult] = useState<{ error?: string; success?: string }>({})
  const [pending, startTransition] = useTransition()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = event.currentTarget
    const data = new FormData(form)
    setResult({})
    startTransition(async () => {
      try {
        const response = await (booking ? submitOccasionRequest(data) : addManualCustomer(data))
        setResult(response)
        if (response.success) form.reset()
      } catch {
        setResult({ error: 'تعذّر الإرسال. حاول مرة أخرى.' })
      }
    })
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span>اسم العميل</span>
          <Input name="name" autoComplete="name" maxLength={60} required />
        </label>
        <label className="space-y-1 text-sm">
          <span>رقم الهاتف</span>
          <Input name="phone" type="tel" dir="ltr" autoComplete="tel" maxLength={30} required />
        </label>
        {booking && <>
          <label className="space-y-1 text-sm">
            <span>نوع المناسبة</span>
            <Input name="occasion" maxLength={60} required />
          </label>
          <label className="space-y-1 text-sm">
            <span>عدد الضيوف</span>
            <Input name="guests" type="number" min={1} max={1000} required />
          </label>
          <label className="space-y-1 text-sm">
            <span>التاريخ</span>
            <Input name="date" type="date" required />
          </label>
          <label className="space-y-1 text-sm">
            <span>الوقت (بتوقيت القاهرة)</span>
            <Input name="time" type="time" required />
          </label>
          <label className="space-y-1 text-sm sm:col-span-2">
            <span>تفاصيل إضافية (اختياري)</span>
            <textarea name="notes" className="block w-full rounded-lg border border-input bg-background p-2 text-foreground" rows={3} maxLength={1000} />
          </label>
        </>}
      </fieldset>
      <Button type="submit" disabled={pending}>
        {pending ? 'جارٍ الإرسال…' : booking ? 'إرسال طلب الحجز' : 'حفظ العميل'}
      </Button>
      {result.error && <p role="alert" className="text-sm text-destructive">{result.error}</p>}
      {result.success && <p role="status" className="text-sm">{result.success}</p>}
    </form>
  )
}
