'use client'

import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'

export function NewStockIngredient({ branches, onClose, onCreated }: {
  branches: { id: string; name: string }[]
  onClose: () => void
  onCreated: () => void
}) {
  const [branchId, setBranchId] = useState(branches.length === 1 ? branches[0].id : '')
  const [name, setName] = useState('')
  const [unit, setUnit] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function create(event: FormEvent) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError('')
    try {
      const response = await fetch('/api/staff/inventory/items', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ branchId, name, unit }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error ?? 'تعذّر إضافة الصنف.')
      onCreated()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'تعذّر إضافة الصنف.')
    } finally {
      setPending(false)
    }
  }

  return (
    <Modal onClose={onClose} dismissible={!pending} aria-labelledby="stock-ingredient-title" className="fixed inset-0 grid place-items-center bg-black/40 p-3">
      <form onSubmit={create} className="w-full max-w-md space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 className="text-lg font-bold" id="stock-ingredient-title">إضافة صنف مخزون</h2>
        <label className="grid gap-1 text-sm">الفرع
          <select className="min-h-11 rounded-md border border-border bg-background px-3" value={branchId} onChange={event => setBranchId(event.target.value)} required disabled={pending}>
            <option value="">اختر الفرع</option>
            {branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">اسم الصنف
          <Input value={name} onChange={event => setName(event.target.value)} maxLength={100} required disabled={pending} />
        </label>
        <label className="grid gap-1 text-sm">وحدة القياس
          <Input value={unit} onChange={event => setUnit(event.target.value)} placeholder="مثلاً جم، مل، أو قطعة" maxLength={20} required disabled={pending} />
        </label>
        <p className="text-xs text-muted-foreground">الصنف يبدأ برصيد صفر. سجّل استلام أول كمية وتكلفتها من حركة المخزون.</p>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending || !branchId || !name.trim() || !unit.trim()}>{pending ? 'جاري الحفظ…' : 'إضافة الصنف'}</Button>
          <Button variant="outline" onClick={onClose} disabled={pending}>إلغاء</Button>
        </div>
      </form>
    </Modal>
  )
}
