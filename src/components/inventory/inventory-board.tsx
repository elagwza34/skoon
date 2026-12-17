'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { EmptyState } from '@/components/ui/empty-state'
import { Icon } from '@/components/ui/icon'
import { Segmented } from '@/components/ui/segmented'
import { formatNumber, formatRelative } from '@/lib/format'
import type { InventoryBatchRow, InventoryMovement, InventoryRow } from '@/lib/staff-inventory'
import { NewStockIngredient } from './new-stock-ingredient'
import { Modal } from '@/components/ui/modal'
import { inventoryDate, inventoryQuantity } from '@/lib/inventory-presentation'

type MovementKind = 'inbound' | 'outbound' | 'adjustment'
const movementLabels: Record<string, string> = { inbound: 'استلام', outbound: 'صرف', adjustment: 'تسوية جرد', consumption: 'استهلاك طلب', waste: 'هدر' }

/**
 * Inventory board — real stock levels + movement history from the DB.
 * Manager+ can record inbound/outbound/adjustment movements (server-side,
 * transactional, branch-scoped via the movement API).
 */
export function InventoryBoard({
  items,
  movements,
  batches,
  canManage,
  createBranches = [],
}: {
  items: InventoryRow[]
  movements: InventoryMovement[]
  batches: InventoryBatchRow[]
  canManage: boolean
  createBranches?: { id: string; name: string }[]
}) {
  const router = useRouter()
  const [refreshing, startTransition] = useTransition()
  const [query, setQuery] = useState('')
  const [lowOnly, setLowOnly] = useState(false)
  const [branchFilter, setBranchFilter] = useState('')
  const [creatingIngredient, setCreatingIngredient] = useState(false)

  // Movement form state (manager+)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [kind, setKind] = useState<MovementKind>('inbound')
  const [qty, setQty] = useState('')
  const [notes, setNotes] = useState('')
  const [unitCost, setUnitCost] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  useEffect(() => {
    const refresh = () => {
      if (!saving && !refreshing && navigator.onLine && document.visibilityState === 'visible') {
        startTransition(() => router.refresh())
      }
    }
    const timer = window.setInterval(refresh, 5000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [router, refreshing, saving])

  const rows = useMemo(() => {
    const q = query.trim()
    return items.filter(
      (i) => (!lowOnly || i.isLow) && (!q || i.name.includes(q)) && (!branchFilter || i.branchId === branchFilter),
    )
  }, [items, lowOnly, query, branchFilter])

  const lowCount = items.filter((i) => i.isLow && (!branchFilter || i.branchId === branchFilter)).length

  function openMovement(id: string) {
    setActiveId(id)
    setKind('inbound')
    setQty('')
    setNotes('')
    setUnitCost('')
    setExpiresAt('')
    setError(null)
    setSuccess(null)
  }

  function closeMovement() {
    setActiveId(null)
    setError(null)
  }

  async function submitMovement() {
    if (!activeId || saving) return
    const qtyNum = Number(qty)
    if (!qty.trim() || !Number.isFinite(qtyNum) || qtyNum < 0 || (kind !== 'adjustment' && qtyNum === 0)) {
      setError('أدخل كمية صالحة للحركة.')
      return
    }
    setSaving(true)
    setError(null)
    setSuccess(null)
    try {
      const res = await fetch(`/api/staff/inventory/${activeId}/movement`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: kind, quantity: qtyNum, notes: notes.trim() || undefined, unitCost: kind === 'inbound' ? Number(unitCost) : undefined, expiresAt: kind === 'inbound' && expiresAt ? new Date(`${expiresAt}T00:00:00`).toISOString() : undefined }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'فشل تسجيل الحركة')
      setSuccess('تم تسجيل الحركة')
      setActiveId(null)
      setQty('')
      setNotes('')
      startTransition(() => router.refresh())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فشل تسجيل الحركة')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {creatingIngredient && <NewStockIngredient branches={createBranches} onClose={() => setCreatingIngredient(false)} onCreated={() => {
        setCreatingIngredient(false)
        setSuccess('تم إضافة صنف المخزون. سجّل الاستلام لإضافة الكمية.')
        startTransition(() => router.refresh())
      }} />}
      <div className="flex flex-wrap items-center gap-3">
        {createBranches.length > 0 && <Button onClick={() => setCreatingIngredient(true)}>إضافة صنف مخزون</Button>}
        {createBranches.length > 1 && <label className="flex items-center gap-2 text-sm">الفرع
          <select value={branchFilter} onChange={event => setBranchFilter(event.target.value)} className="min-h-11 rounded-md border border-border bg-card px-3">
            <option value="">كل الفروع</option>
            {createBranches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </select>
        </label>}
        <Input
          icon="search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="ابحث عن صنف…" aria-label="بحث المخزون" className="max-w-xs"
        />
        <button
          type="button" onClick={() => setLowOnly((v) => !v)} aria-pressed={lowOnly}
          className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3.5 py-1.5 text-sm font-medium text-muted-foreground hover:bg-accent"
        >
          <Icon name={lowOnly ? 'check' : 'flame'} size={16} />
          منخفض فقط ({formatNumber(lowCount)})
        </button>
      </div>

      {success ? (
        <p role="status" className="rounded-md bg-success/10 px-3 py-2 text-sm text-success">{success}</p>
      ) : null}
      {error && !activeId ? (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>
      ) : null}

      {canManage && activeId ? (
        <Modal aria-labelledby="stock-movement-title" onClose={closeMovement} dismissible={!saving} className="fixed inset-0 grid place-items-center bg-black/40 p-3">
        <Card className="max-h-[90dvh] w-full max-w-xl overflow-y-auto">
          <CardHeader className="flex-row items-center justify-between">
            <h2 id="stock-movement-title" className="font-semibold">حركة مخزون · {items.find((i) => i.id === activeId)?.name ?? ''}</h2>
            <Button size="sm" variant="ghost" onClick={closeMovement} aria-label="إغلاق" disabled={saving}>
              <Icon name="close" size={16} />
            </Button>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Segmented
              options={[
                { value: 'inbound', label: 'استلام' },
                { value: 'outbound', label: 'صرف' },
                { value: 'adjustment', label: 'تسوية جرد' },
              ]}
              value={kind}
              onChange={(v) => setKind(v as MovementKind)}
              ariaLabel="نوع الحركة"
            />
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">
                {kind === 'adjustment' ? 'الكمية الفعلية بعد الجرد' : 'الكمية'} ({items.find((i) => i.id === activeId)?.unit ?? ''})
              </span>
              <Input
                type="number" inputMode="decimal" step="0.001" min="0"
                value={qty} onChange={(e) => setQty(e.target.value)}
                placeholder="0.00" aria-label="الكمية"
              />
            </label>
            {kind === 'inbound' ? <div className="grid gap-3 sm:grid-cols-2"><label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">تكلفة الوحدة *</span><Input type="number" inputMode="decimal" step="0.0001" min="0" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} placeholder="0.00" /></label><label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">تاريخ الانتهاء (اختياري)</span><Input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} /></label></div> : null}
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">السبب / ملاحظة (اختياري)</span>
              <Input
                value={notes} onChange={(e) => setNotes(e.target.value)}
                placeholder="سبب الحركة" aria-label="السبب" maxLength={255}
              />
            </label>
            {error ? (
              <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>
            ) : null}
            <div className="flex items-center gap-2">
              <Button size="sm" disabled={saving} onClick={submitMovement}>
                <Icon name="check" size={16} /> {saving ? 'جاري الحفظ…' : 'تسجيل الحركة'}
              </Button>
              <Button size="sm" variant="ghost" onClick={closeMovement} disabled={saving}>
                إلغاء
              </Button>
            </div>
          </CardContent>
        </Card>
        </Modal>
      ) : null}

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <div>
            <h2 className="font-semibold">رصيد الأصناف ({formatNumber(rows.length)})</h2>
            <p className="text-sm text-muted-foreground">المتاح = الرصيد الفعلي − الكمية المحجوزة للطلبات.</p>
          </div>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <EmptyState icon="inventory" title="لا توجد أصناف مطابقة" description="غيّر البحث أو الفلتر. لإضافة مكوّن جديد، استخدم زر إضافة صنف مخزون." />
          ) : (
            <ul className="divide-y divide-border">
              {rows.map(item => (
                <li key={item.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] sm:items-center">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="break-words font-semibold">{item.name}</h3>
                      <Badge tone={item.isLow ? 'warning' : 'success'}>{item.isLow ? 'منخفض' : 'متوفر'}</Badge>
                    </div>
                    {item.branchName && <p className="text-xs text-muted-foreground">{item.branchName}</p>}
                  </div>
                  <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-sm min-[480px]:grid-cols-4">
                    {[
                      { label: 'المتاح', value: item.availableQty },
                      { label: 'الفعلي', value: item.qty },
                      { label: 'المحجوز', value: item.reservedQty },
                      { label: 'حد التنبيه', value: item.minQty },
                    ].map(({ label, value }) => (
                      <div key={label} className="min-w-0">
                        <dt className="text-xs text-muted-foreground">{label}</dt>
                        <dd className={label === 'المتاح' ? 'font-bold tabular-nums' : 'tabular-nums'}>
                          {value === null ? '—' : <><bdi>{inventoryQuantity(value)}</bdi> {item.unit}</>}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {canManage && <Button size="sm" variant="outline" className="justify-self-start" aria-label={`تسجيل حركة: ${item.name}`} onClick={() => openMovement(item.id)}>تسجيل حركة</Button>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <details className="rounded-xl border border-border bg-card">
        <summary className="cursor-pointer p-3 font-medium">الدفعات والصلاحية ({formatNumber(batches.length)})</summary>
        <div className="border-t border-border px-3 text-sm">
          <p className="py-2 text-muted-foreground">الصرف من الأقرب انتهاءً أولًا. التكلفة تُحسب من أقدم استلام أولًا.</p>
          {!batches.length && <p className="pb-3">لا توجد دفعات متاحة.</p>}
          <ul className="divide-y divide-border">
            {batches.map(batch => (
              <li key={batch.id} className="space-y-1 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{batch.itemName}</strong>
                  <Badge tone={batch.state === 'expired' ? 'destructive' : batch.state === 'expiring' ? 'warning' : 'success'}>
                    {batch.state === 'expired' ? 'منتهية' : batch.state === 'expiring' ? 'قريبة الانتهاء' : 'متاحة'}
                  </Badge>
                </div>
                <p>متبقّي {inventoryQuantity(batch.remainingQty)} · انتهاء {inventoryDate(batch.expiresAt)}</p>
                <p className="break-words text-muted-foreground">تكلفة الوحدة {formatNumber(Number(batch.unitCost), 4)} · رصيد التكلفة {inventoryQuantity(batch.remainingCostQty)} · المورد {batch.supplierReference ?? '—'}</p>
              </li>
            ))}
          </ul>
        </div>
      </details>

      <details className="rounded-xl border border-border bg-card">
        <summary className="cursor-pointer p-3 font-medium">أحدث الحركات ({formatNumber(movements.length)})</summary>
        <div className="border-t border-border px-3">
          {movements.length === 0 ? (
            <p className="py-2 text-center text-sm text-muted-foreground">لا توجد حركات مسجلة بعد.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border/60">
              {movements.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium text-foreground">{m.itemName}</span>
                    <span className="break-words text-xs text-muted-foreground">{movementLabels[m.type] ?? m.type}{m.reason ? ` · ${m.reason}` : ''}</span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end">
                    <span className="font-medium">{inventoryQuantity(m.qty)}</span>
                    <span className="text-xs text-muted-foreground">{formatRelative(new Date(m.createdAt))}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </div>
  )
}
