'use client'

import { useState, type ReactNode } from 'react'
import { Segmented } from '@/components/ui/segmented'

const sections = [
  { value: 'stock', label: 'المخزون' },
  { value: 'waste', label: 'الهدر' },
  { value: 'counts', label: 'الجرد' },
] as const
type Section = (typeof sections)[number]['value']

export function InventoryWorkspace({ stock, waste, counts }: Record<Section, ReactNode>) {
  const [active, setActive] = useState<Section>('stock')
  const [visited, setVisited] = useState<Section[]>(['stock'])
  const panels = { stock, waste, counts }
  return (
    <div dir="rtl" className="mx-auto w-full max-w-6xl space-y-4">
      <header>
        <h1 className="text-2xl font-bold">المخزون</h1>
        <p className="text-sm text-muted-foreground">راجع الكميات المتاحة، سجّل الهدر، أو اعمل جرد للفرع.</p>
      </header>
      <Segmented options={[...sections]} value={active} ariaLabel="أقسام المخزون" onChange={section => {
        setActive(section)
        setVisited(previous => previous.includes(section) ? previous : [...previous, section])
      }} />
      {sections.map(section => visited.includes(section.value) && (
        <section key={section.value} aria-label={section.label} hidden={active !== section.value}>
          {panels[section.value]}
        </section>
      ))}
    </div>
  )
}
