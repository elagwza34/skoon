'use client'

import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { deleteCustomer } from '@/lib/customer-actions'

export function DeleteCustomerButton({ name, phone }: { name: string; phone: string | null }) {
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string>()

  function remove() {
    if (!window.confirm(`هل تريد حذف «${name}»${phone ? ` (${phone})` : ''} من سجل العملاء؟ ستظل طلباته وفواتيره محفوظة.`)) return
    setError(undefined)
    startTransition(async () => {
      try {
        const result = await deleteCustomer({ name, phone })
        setError(result.error)
      } catch {
        setError('تعذّر حذف العميل. حاول مرة أخرى.')
      }
    })
  }

  return (
    <>
      <Button type="button" variant="destructive" size="sm" disabled={pending} aria-label={`حذف العميل ${name}`} onClick={remove}>
        {pending ? 'جارٍ الحذف…' : 'حذف'}
      </Button>
      {error && <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>}
    </>
  )
}
