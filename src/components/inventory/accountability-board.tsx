'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatCurrency } from '@/lib/format'

type Row = {
  id: string; employee: string; status: string; amount: string; waivedAmount: string; remaining: string
  waste: { reason: string; cause: string } | null
}
const amountLabel = (value: string) => formatCurrency(Number(value))

export function AccountabilityBoard({ canManage }: { canManage: boolean }) {
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function load() {
    setLoading(true)
    setError('')
    try {
      const response = await fetch('/api/staff/inventory/accountability')
      const data = await response.json()
      if (!response.ok) throw new Error(data.error ?? 'تعذّر تحميل المساءلات.')
      setRows(data.records)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذّر تحميل المساءلات.') }
    finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])
  async function waive(id: string, amount: number, reason: string) {
    const response = await fetch(`/api/staff/inventory/accountability/${id}/waive`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amount, reason }),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) throw new Error(data?.error ?? 'تعذّر تسجيل الإعفاء.')
    setNotice('تم تسجيل الإعفاء.')
    await load()
  }

  return (
    <div className="space-y-2 border-t border-border p-3 text-sm">
      <p className="text-muted-foreground">سجل للمراجعة والإعفاءات. مافيش خصم تلقائي من الرواتب.</p>
      {notice && <p role="status" className="text-success">{notice}</p>}
      {loading ? <p role="status">جاري التحميل…</p> : error ? <div className="space-y-2">
        <p role="alert" className="text-destructive">{error}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>إعادة المحاولة</Button>
      </div> : !rows.length ? <p>مافيش مساءلات مسجّلة.</p> : (
        <ul className="divide-y divide-border">
          {rows.map(row => (
            <li key={row.id} className="space-y-1 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <strong>{row.employee}</strong>
                <Badge tone={row.status === 'pending_review' ? 'warning' : 'success'}>{row.status === 'pending_review' ? 'بانتظار المراجعة' : 'تمت المراجعة'}</Badge>
              </div>
              <p className="break-words text-muted-foreground">{row.waste?.reason ?? '—'}</p>
              <p>الأصل {amountLabel(row.amount)} · المعفى {amountLabel(row.waivedAmount)} · <strong>المتبقي {amountLabel(row.remaining)}</strong></p>
              {canManage && Number(row.remaining) > 0 && <WaiverForm remaining={Number(row.remaining)} onSubmit={(amount, reason) => waive(row.id, amount, reason)} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function WaiverForm({ remaining, onSubmit }: { remaining: number; onSubmit: (amount: number, reason: string) => Promise<void> }) {
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const valid = /^\d+(?:\.\d{1,2})?$/.test(amount) && Number(amount) > 0 && Number(amount) <= remaining && reason.trim().length >= 3
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try { await onSubmit(Number(amount), reason.trim()) }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذّر تسجيل الإعفاء.') }
    finally { setBusy(false) }
  }
  return <details>
    <summary className="min-h-11 cursor-pointer py-2 font-medium">تسجيل إعفاء</summary>
    <form onSubmit={save} className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1">المبلغ
          <Input required type="number" min="0.01" max={remaining} step="0.01" value={amount} disabled={busy} onChange={event => setAmount(event.target.value)} />
        </label>
        <label className="grid gap-1">سبب الإعفاء
          <Input required minLength={3} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
        </label>
      </div>
      {error && <p className="text-destructive" role="alert">{error}</p>}
      <Button type="submit" size="sm" disabled={!valid || busy}>{busy ? 'جاري الحفظ…' : 'تأكيد الإعفاء'}</Button>
    </form>
  </details>
}
