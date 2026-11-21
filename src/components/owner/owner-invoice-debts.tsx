'use client'

import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { formatCurrency } from '@/lib/format'
import { groupInvoiceDebts, type InvoiceDebtInfo, type InvoiceRange } from '@/lib/owner-invoice-view'
import type { InvoiceRow } from '@/lib/staff-invoices'

export type InvoiceDebtor = { id: string; name: string; branchId: string | null; branch: string | null; isOwner: boolean }
export type InvoiceDebtWorkspace = { people: InvoiceDebtor[]; debts: Record<string, InvoiceDebtInfo> }

const money = (amount: string) => formatCurrency(Number(amount))
const statusLabels = { open: 'مستحقة', paid: 'مسددة', cancelled: 'ملغاة أو مؤرشفة', adjusted: 'أُغلقت بعد تعديل الفاتورة' }
const assignedDate = new Intl.DateTimeFormat('ar-EG', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Cairo' })

export function OwnerInvoiceDebtReport({ invoices, range }: {
  invoices: (InvoiceRow & { debt?: InvoiceDebtInfo })[]
  range: InvoiceRange
}) {
  const groups = groupInvoiceDebts(invoices, range)
  return (
    <section aria-label="مديونيات الفواتير" className="space-y-3">
      <p className="text-sm text-muted-foreground">سجّل السداد من شاشة الكاشير باستخدام رقم الفاتورة. بيتحدّث المتبقي هنا من التحصيل المسجّل على نفس الفاتورة.</p>
      {!range.error && !groups.length && <p className="rounded-lg border p-4 text-sm">لا توجد فواتير محمّلة في النطاق المحدد.</p>}
      {groups.map(group => (
        <details key={group.debtorId} className="rounded-lg border border-border bg-card">
          <summary className="cursor-pointer p-3">
            <span className="font-semibold">{group.debtorName}</span>
            <span className="ms-2 text-sm text-muted-foreground">{group.invoices.length} فاتورة</span>
            <span className="mt-1 grid gap-1 text-sm sm:grid-cols-3">
              <span>إجمالي المحمّل: {money(group.amount)}</span>
              <span>المسدّد: {money(group.paid)}</span>
              <strong>المتبقي: {money(group.remaining)}</strong>
            </span>
          </summary>
          <ul className="divide-y border-t border-border">
            {group.invoices.map(({ invoice, debt, paid, remaining, status }) => (
              <li key={invoice.id} className="space-y-1 p-3 text-sm">
                <p className="font-medium"><bdi>{invoice.number}</bdi> · {invoice.branch} · {statusLabels[status]}</p>
                <p>المحمّل {money(debt.amount)} · المسدّد {money(paid)} · المتبقي {money(remaining)}</p>
                <p className="break-words text-muted-foreground">{assignedDate.format(new Date(debt.assignedAt))} · {debt.reason}</p>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </section>
  )
}

export function AssignInvoiceDebtModal({ invoice, people, onClose, onAssigned }: {
  invoice: InvoiceRow
  people: InvoiceDebtor[]
  onClose: () => void
  onAssigned: (debt: InvoiceDebtInfo) => void
}) {
  const [debtorId, setDebtorId] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const eligible = people.filter(person => person.isOwner || (invoice.branchId !== undefined && person.branchId === invoice.branchId))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !debtorId || reason.trim().length < 3) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/staff/invoices/${invoice.id}/debt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ debtorId, reason, expectedAmount: invoice.remaining }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.debt) throw new Error(data?.error ?? 'تعذر تحميل الفاتورة.')
      onAssigned(data.debt)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'تعذر تحميل الفاتورة.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal aria-labelledby="assign-invoice-debt-title" onClose={onClose} dismissible={!busy} className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border bg-card p-4 text-foreground">
      <form onSubmit={submit} className="space-y-3">
        <h2 id="assign-invoice-debt-title" className="font-bold">تحميل فاتورة <bdi>{invoice.number}</bdi></h2>
        <p className="text-sm">المبلغ اللي هيتسجل كمديونية: <strong>{money(invoice.remaining)}</strong></p>
        <label className="grid gap-1 text-sm">الموظف أو المالك
          <select required value={debtorId} onChange={event => setDebtorId(event.target.value)} disabled={busy} className="min-h-11 w-full rounded-md border border-border bg-background px-3">
            <option value="">اختر الشخص</option>
            {eligible.map(person => <option key={person.id} value={person.id}>{person.name} · {person.isOwner ? 'مالك' : person.branch}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">سبب التحميل
          <Input required minLength={3} maxLength={255} value={reason} onChange={event => setReason(event.target.value)} disabled={busy} />
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy || !debtorId || reason.trim().length < 3}>{busy ? 'جارٍ التسجيل…' : 'تأكيد التحميل'}</Button>
          <Button variant="outline" onClick={onClose} disabled={busy}>إلغاء</Button>
        </div>
      </form>
    </Modal>
  )
}
