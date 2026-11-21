'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Modal } from '@/components/ui/modal'
import { countDraftProgress, inventoryDate } from '@/lib/inventory-presentation'
import { formatCurrency } from '@/lib/format'

type Count = { id: string; branchId: string; type: string; status: string; responsible: string; createdAt: string; snapshotAt: string; postedAt?: string | null; _count?: { lines: number } }
type Line = {
  id: string; expectedQuantity: string; countedQuantity?: string | null; varianceQuantity?: string | null; fifoCostTotal?: string | null
  inventoryItem: { name: string; unit: string }; inventoryBatch?: { id: string; expiresAt?: string | null } | null
}
type Detail = Omit<Count, 'responsible'> & { responsible: { name: string }; lines: Line[] }
type Branch = { id: string; name: string }
const labels: Record<string, string> = {
  weekly: 'أسبوعي', monthly: 'شهري', ad_hoc: 'إضافي', draft: 'مسودة', counting: 'قيد العد', submitted: 'بانتظار المراجعة', posted: 'مُرحّل', cancelled: 'ملغي',
}
const statusTone = (status: string) => status === 'posted' ? 'success' : status === 'cancelled' ? 'destructive' : 'warning'
const selectClass = 'min-h-11 w-full rounded-md border border-border bg-background px-3'

async function countRequest(url: string, message: string, body?: object) {
  const response = await fetch(url, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(data?.error ?? message)
  return data
}

export function StockCountBoard({ canManage, branchId, branches = [] }: { canManage: boolean; branchId?: string | null; branches?: Branch[] }) {
  const [counts, setCounts] = useState<Count[]>([])
  const [detail, setDetail] = useState<Detail | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmSubmit, setConfirmSubmit] = useState(false)
  const baseUrl = '/api/staff/inventory/counts'

  async function load() {
    setLoading(true)
    try { setCounts((await countRequest(baseUrl, 'تعذّر تحميل جلسات الجرد.')).counts ?? []) }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذّر تحميل جلسات الجرد.') }
    finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])

  async function show(id: string) {
    const response = await countRequest(`${baseUrl}/${id}`, 'تعذّر تحميل تفاصيل الجرد.')
    setDetail(response.count)
    setDraft({})
  }

  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try { await task() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذّر تنفيذ الإجراء.') }
    finally { setBusy(false) }
  }

  async function action(name: 'lines' | 'submit' | 'start', body: object = {}) {
    if (!detail) return
    await countRequest(`${baseUrl}/${detail.id}/${name}`, 'تعذّر تنفيذ إجراء الجرد.', body)
    await show(detail.id)
    await load()
  }

  const editable = !!detail && canManage && ['draft', 'counting'].includes(detail.status)
  const progress = countDraftProgress((detail?.lines ?? []).map(line => ({ ...line, countedQuantity: draft[line.id] ?? line.countedQuantity })))
  const changedLines = progress.lines.filter(line => draft[line.lineId] !== undefined)
  const dirty = Object.keys(draft).length > 0
  const clearedSaved = detail?.lines.some(line => line.countedQuantity != null && draft[line.id] !== undefined && !draft[line.id].trim())
  const branchName = (id: string) => branches.find(branch => branch.id === id)?.name

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{detail ? `جلسة جرد #${detail.id}` : 'الجرد'}</h2>
          <p className="text-sm text-muted-foreground">{detail ? 'عدّ الكمية الموجودة فعليًا، واحفظها قبل الإرسال للمراجعة.' : 'افتح جلسة لتسجيل العدّ ومقارنته برصيد النظام.'}</p>
        </div>
        {detail ? <Button size="sm" variant="outline" disabled={busy} onClick={() => {
          if (dirty && !window.confirm('فيه كميات لسه ما اتحفظتش. ترجع لقائمة الجلسات؟')) return
          setDetail(null); setDraft({}); setError(''); setNotice('')
        }}>رجوع للجلسات</Button>
          : canManage && <Button onClick={() => { setError(''); setCreating(true) }} disabled={!branchId && !branches.length}>جلسة جرد جديدة</Button>}
      </CardHeader>
      <CardContent className="space-y-3">
        {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        {notice && <p role="status" className="text-sm text-success">{notice}</p>}
        {detail ? (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <Badge tone={statusTone(detail.status)}>{labels[detail.status] ?? detail.status}</Badge>
              {branchName(detail.branchId) && <span>{branchName(detail.branchId)}</span>}
              <span>المسؤول: {detail.responsible.name}</span>
              <span className="text-muted-foreground">وقت تسجيل الرصيد المتوقع: {inventoryDate(detail.snapshotAt)}</span>
            </div>
            {editable && detail.lines.length > 0 && (
              <p className="rounded-md bg-muted/50 p-2 text-sm">{progress.lines.length} من {detail.lines.length} أصناف اتعدّت. اكتب 0 لو الصنف خلص.</p>
            )}
            {detail.status === 'submitted' && <p className="rounded-md bg-muted/50 p-2 text-sm">الجلسة في المراجعة. ترحيل الفروقات للمخزون غير متاح من الشاشة دي.</p>}
            {!detail.lines.length && <p className="text-sm text-muted-foreground">الجلسة مافيهاش أصناف للعدّ.</p>}
            <ul className="divide-y divide-border">
              {detail.lines.map(line => (
                <li key={line.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:items-center">
                  <div>
                    <h3 className="break-words font-medium">{line.inventoryItem.name}</h3>
                    <p className="text-xs text-muted-foreground">{line.inventoryItem.unit}{line.inventoryBatch?.expiresAt ? ` · انتهاء الدفعة ${inventoryDate(line.inventoryBatch.expiresAt)}` : ''}</p>
                  </div>
                  <dl className="grid grid-cols-2 items-end gap-x-2 gap-y-1 text-sm min-[500px]:grid-cols-4">
                    <div><dt className="text-xs text-muted-foreground">المتوقع</dt><dd><bdi>{line.expectedQuantity}</bdi></dd></div>
                    <div>
                      {editable ? <><dt className="sr-only">العدد الفعلي</dt><dd><label className="grid gap-1 text-xs text-muted-foreground">العدد الفعلي
                        <Input type="number" min="0" step="0.001" inputMode="decimal" aria-label={`العدد الفعلي: ${line.inventoryItem.name}`} value={draft[line.id] ?? line.countedQuantity ?? ''} disabled={busy}
                          onChange={event => setDraft(previous => ({ ...previous, [line.id]: event.target.value }))} />
                      </label></dd></> : <><dt className="text-xs text-muted-foreground">العدد الفعلي</dt><dd><bdi>{line.countedQuantity ?? '—'}</bdi></dd></>}
                    </div>
                    <div><dt className="text-xs text-muted-foreground">الفرق</dt><dd><bdi>{line.varianceQuantity ?? '—'}</bdi></dd></div>
                    <div><dt className="text-xs text-muted-foreground">تكلفة الفرق</dt><dd>{line.fifoCostTotal == null ? '—' : formatCurrency(Number(line.fifoCostTotal))}</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
            {editable && (
              <>
                {clearedSaved && <p className="text-sm text-destructive">أدخل قيمة بدل العدد المحفوظ اللي مسحته، أو اكتب 0 لو الصنف خلص.</p>}
                {progress.invalid > 0 && <p className="text-sm text-destructive">أدخل كميات غير سالبة، بحد أقصى 3 منازل عشرية.</p>}
                {dirty && !clearedSaved && !progress.invalid && <p className="text-xs text-muted-foreground">احفظ التعديلات قبل إرسال الجرد.</p>}
                <div className="flex flex-wrap gap-2 border-t pt-3">
                  {detail.status === 'draft' && <Button variant="outline" disabled={busy || dirty} onClick={() => void run(() => action('start'))}>بدء العد</Button>}
                  <Button disabled={busy || !!clearedSaved || !!progress.invalid || !changedLines.length} onClick={() => void run(async () => {
                    await action('lines', { lines: changedLines })
                    setNotice('تم حفظ الكميات اللي اتعدّت.')
                  })}>حفظ التقدم</Button>
                  <Button variant="outline" disabled={busy || dirty || !!progress.missing || !!progress.invalid || !detail.lines.length} onClick={() => setConfirmSubmit(true)}>إرسال للمراجعة</Button>
                </div>
              </>
            )}
          </>
        ) : loading ? <p role="status" className="text-sm text-muted-foreground">جاري تحميل جلسات الجرد…</p>
          : !counts.length ? <p className="text-sm text-muted-foreground">مافيش جلسات جرد.</p>
          : <ul className="divide-y divide-border">
            {counts.map(count => (
              <li key={count.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><strong>جرد {labels[count.type] ?? count.type} #{count.id}</strong><Badge tone={statusTone(count.status)}>{labels[count.status] ?? count.status}</Badge></div>
                  <p className="text-sm text-muted-foreground">{branchName(count.branchId) ? `${branchName(count.branchId)} · ` : ''}{count.responsible} · {count._count?.lines ?? 0} صنف · {inventoryDate(count.createdAt)}</p>
                  <p className="text-xs text-muted-foreground">وقت تسجيل الرصيد المتوقع: {inventoryDate(count.snapshotAt)}{count.postedAt && ` · الترحيل: ${inventoryDate(count.postedAt)}`}</p>
                </div>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => show(count.id))}>فتح الجلسة</Button>
              </li>
            ))}
          </ul>}
        {!detail && !loading && error && <Button size="sm" variant="outline" onClick={() => { setError(''); void load() }}>إعادة التحميل</Button>}
      </CardContent>

      {creating && <NewCount branches={branches} branchId={branchId} onClose={() => setCreating(false)} onCreated={id => {
        setCreating(false)
        void run(async () => { await show(id); await load() })
      }} />}
      {confirmSubmit && (
        <Modal aria-labelledby="submit-count-title" onClose={() => setConfirmSubmit(false)} dismissible={!busy} className="fixed inset-0 grid place-items-center bg-black/40 p-3">
          <div className="w-full max-w-md space-y-3 rounded-xl border bg-card p-4">
            <h2 id="submit-count-title" className="font-bold">إرسال الجرد للمراجعة</h2>
            <p className="text-sm">بعد الإرسال، الكميات دي هتتقفل للتعديل.</p>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => void run(async () => { await action('submit'); setConfirmSubmit(false); setNotice('تم إرسال الجرد للمراجعة.') })}>تأكيد الإرسال</Button>
              <Button variant="outline" disabled={busy} onClick={() => setConfirmSubmit(false)}>إلغاء</Button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  )
}

function NewCount({ branches, branchId, onClose, onCreated }: {
  branches: Branch[]; branchId?: string | null; onClose: () => void; onCreated: (id: string) => void
}) {
  const [branch, setBranch] = useState(branches.find(item => item.id === branchId)?.id
    ?? (branches.length === 1 ? branches[0].id : !branches.length ? branchId ?? '' : ''))
  const [type, setType] = useState('weekly')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const attempt = useRef<{ scope: string; key: string } | null>(null)

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !branch) return
    setSaving(true)
    setError('')
    const scope = JSON.stringify([branch, type])
    if (attempt.current?.scope !== scope) attempt.current = { scope, key: crypto.randomUUID() }
    try {
      const response = await countRequest('/api/staff/inventory/counts', 'تعذّر إنشاء الجرد.', { branchId: branch, type, idempotencyKey: attempt.current.key })
      onCreated(response.count.id)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذّر إنشاء الجرد.') }
    finally { setSaving(false) }
  }

  return (
    <Modal aria-labelledby="new-count-title" onClose={onClose} dismissible={!saving} className="fixed inset-0 grid place-items-center bg-black/40 p-3">
      <form onSubmit={create} className="w-full max-w-md space-y-3 rounded-xl border bg-card p-4">
        <h2 id="new-count-title" className="font-bold">جلسة جرد جديدة</h2>
        {branches.length > 0 && <label className="grid gap-1 text-sm">الفرع
          <select className={selectClass} aria-label="الفرع" required value={branch} disabled={saving} onChange={event => setBranch(event.target.value)}>
            <option value="">اختر الفرع</option>
            {branches.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        <label className="grid gap-1 text-sm">نوع الجرد
          <select className={selectClass} value={type} disabled={saving} onChange={event => setType(event.target.value)}>
            {['weekly', 'monthly', 'ad_hoc'].map(value => <option key={value} value={value}>{labels[value]}</option>)}
          </select>
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={saving || !branch}>{saving ? 'جاري الإنشاء…' : 'إنشاء الجلسة'}</Button>
          <Button variant="outline" disabled={saving} onClick={onClose}>إلغاء</Button>
        </div>
      </form>
    </Modal>
  )
}
