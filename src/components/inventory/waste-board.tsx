'use client'

import { useEffect, useRef, useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { Badge } from '@/components/ui/badge'
import { formatCurrency } from '@/lib/format'
import { inventoryDate, inventoryQuantity, wasteCauseLabels } from '@/lib/inventory-presentation'

type Item = { id: string; name: string; unit: string; branchName?: string }
type Waste = {
  id: string; cause: string; reason: string; quantity: string; costTotal: string; createdAt: string
  responsible?: { name: string } | null; recordedBy?: { name: string } | null
}
const causes = ['damaged', 'expired', 'spoilage', 'kitchen_waste', 'manual_writeoff']

export function WasteBoard({ items, canManage }: { items: Item[]; canManage: boolean }) {
  const router = useRouter()
  const [, refresh] = useTransition()
  const [rows, setRows] = useState<Waste[]>([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [reload, setReload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [created, setCreated] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError('')
    fetch(`/api/staff/inventory/waste?page=${page}&take=25`, { signal: controller.signal }).then(async response => {
      const data = await response.json()
      if (!response.ok) throw new Error(data.error ?? 'تعذّر تحميل سجل الهدر.')
      if (!controller.signal.aborted) { setRows(data.waste); setTotal(data.total) }
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : 'تعذّر تحميل سجل الهدر.')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [page, reload])

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">الهدر</h2>
          <p className="text-sm text-muted-foreground">راجع الكمية والتكلفة وسبب كل حركة.</p>
        </div>
        {canManage && <Button onClick={() => { setCreated(false); setOpen(true) }} disabled={!items.length}>تسجيل هدر</Button>}
      </CardHeader>
      <CardContent>
        {created && <p className="mb-3 text-sm text-success" role="status">تم تسجيل الهدر وتحديث رصيد المخزون.</p>}
        {loading ? <p className="py-3 text-sm text-muted-foreground" role="status">جاري تحميل السجل…</p>
          : loadError ? <div className="space-y-2"><p role="alert" className="text-sm text-destructive">{loadError}</p><Button size="sm" variant="outline" onClick={() => setReload(value => value + 1)}>إعادة المحاولة</Button></div>
          : !rows.length ? <p className="py-3 text-sm text-muted-foreground">مافيش هدر مسجّل.</p>
          : <ul className="divide-y divide-border">
            {rows.map(row => (
              <li key={row.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2"><Badge tone="warning">{wasteCauseLabels[row.cause] ?? row.cause}</Badge><time className="text-xs text-muted-foreground" dateTime={row.createdAt}>{inventoryDate(row.createdAt)}</time></div>
                  <p className="break-words font-medium">{row.reason}</p>
                  <p className="text-xs text-muted-foreground">المسؤول: {row.responsible?.name ?? '—'}{row.recordedBy && ` · سجّله ${row.recordedBy.name}`}</p>
                </div>
                <dl className="flex flex-wrap gap-x-5 text-sm">
                  <div><dt className="text-xs text-muted-foreground">الكمية</dt><dd className="font-semibold">{inventoryQuantity(row.quantity)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">تكلفة الهدر</dt><dd className="font-semibold">{formatCurrency(Number(row.costTotal))}</dd></div>
                </dl>
              </li>
            ))}
          </ul>}
        {total > 25 && <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
          <Button size="sm" variant="outline" disabled={loading || page === 1} onClick={() => setPage(value => value - 1)}>السابق</Button>
          <span className="text-sm">صفحة {page} من {Math.ceil(total / 25)}</span>
          <Button size="sm" variant="outline" disabled={loading || page * 25 >= total} onClick={() => setPage(value => value + 1)}>التالي</Button>
        </div>}
      </CardContent>
      {open && <WasteForm items={items} onClose={() => setOpen(false)} onSaved={() => {
        setOpen(false)
        setCreated(true)
        setPage(1)
        setReload(value => value + 1)
        refresh(() => router.refresh())
      }} />}
    </Card>
  )
}

function WasteForm({ items, onClose, onSaved }: { items: Item[]; onClose: () => void; onSaved: () => void }) {
  const [itemId, setItemId] = useState('')
  const [quantity, setQuantity] = useState('')
  const [cause, setCause] = useState('damaged')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null)
  const item = items.find(entry => entry.id === itemId)
  const validQuantity = /^\d+(?:\.\d{1,3})?$/.test(quantity) && Number(quantity) > 0

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !item || !validQuantity || reason.trim().length < 3) return
    setSaving(true)
    setError('')
    const payload = { itemId, quantity: Number(quantity), cause, reason: reason.trim() }
    const fingerprint = JSON.stringify(payload)
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() }
    try {
      const response = await fetch('/api/staff/inventory/waste', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: attempt.current.key }),
      })
      const data = await response.json().catch(() => null)
      if (response.status === 503) throw new Error('تسجيل الهدر متوقف حاليًا. السجل متاح للمراجعة.')
      if (!response.ok) throw new Error(data?.error ?? 'تعذّر تسجيل الهدر.')
      onSaved()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'تعذّر تسجيل الهدر.')
    } finally { setSaving(false) }
  }

  return (
    <Modal aria-labelledby="waste-form-title" onClose={onClose} dismissible={!saving} className="fixed inset-0 grid place-items-center bg-black/40 p-3">
      <form onSubmit={save} className="max-h-[90dvh] w-full max-w-md space-y-3 overflow-y-auto rounded-xl border border-border bg-card p-4">
        <h2 id="waste-form-title" className="text-lg font-bold">تسجيل هدر</h2>
        <fieldset disabled={saving} className="space-y-3">
          <label className="grid gap-1 text-sm">الصنف
            <select required aria-label="الصنف" className="min-h-11 w-full rounded-md border border-border bg-background px-3" value={itemId} onChange={event => setItemId(event.target.value)}>
              <option value="">اختر الصنف</option>
              {items.map(entry => <option key={entry.id} value={entry.id}>{entry.name}{entry.branchName ? ` · ${entry.branchName}` : ''}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">الكمية التالفة{item ? ` (${item.unit})` : ''}
            <Input required type="number" min="0.001" step="0.001" value={quantity} onChange={event => setQuantity(event.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">نوع الهدر
            <select className="min-h-11 w-full rounded-md border border-border bg-background px-3" value={cause} onChange={event => setCause(event.target.value)}>
              {causes.map(value => <option key={value} value={value}>{wasteCauseLabels[value]}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">السبب
            <Input required minLength={3} maxLength={255} value={reason} onChange={event => setReason(event.target.value)} />
          </label>
        </fieldset>
        {item && validQuantity && <p className="text-sm text-muted-foreground">التأكيد هيخصم {quantity} {item.unit} من {item.name}.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={saving || !item || !validQuantity || reason.trim().length < 3}>{saving ? 'جاري التسجيل…' : 'تأكيد تسجيل الهدر'}</Button>
          <Button variant="outline" onClick={onClose} disabled={saving}>إلغاء</Button>
        </div>
      </form>
    </Modal>
  )
}
