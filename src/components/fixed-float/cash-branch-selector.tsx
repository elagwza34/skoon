import { Button } from '@/components/ui/button'

export function CashBranchSelector({ action, label, branches, branchId }: {
  action: '/main-safe' | '/fixed-float'
  label: string
  branches: { id: bigint; name: string }[]
  branchId?: string
}) {
  return (
    <form action={action} className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
      <label className="grid gap-1 text-sm font-medium">
        {label}
        <select name="branchId" required defaultValue={branchId ?? ''} className="min-h-11 max-w-full rounded-md border border-border bg-background px-3">
          <option value="" disabled>اختر الفرع</option>
          {branches.map(branch => <option key={branch.id.toString()} value={branch.id.toString()}>{branch.name}</option>)}
        </select>
      </label>
      <Button type="submit" disabled={!branches.length}>عرض الفرع</Button>
    </form>
  )
}
