'use client'

import { useId, useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'

export function EmployeePasswordInput({ label, value, onChange }: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <label htmlFor={id} className="text-muted-foreground">{label}</label>
      <div className="relative">
        <Input id={id} className="pe-12" value={value} type={visible ? 'text' : 'password'} autoComplete="new-password" onChange={event => onChange(event.target.value)} />
        <button type="button" className="absolute inset-y-0 end-0 grid w-11 place-items-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" aria-label={visible ? `إخفاء ${label}` : `إظهار ${label}`} aria-controls={id} onClick={() => setVisible(current => !current)}>
          <Icon name={visible ? 'eye-off' : 'eye'} size={18} />
        </button>
      </div>
    </div>
  )
}
