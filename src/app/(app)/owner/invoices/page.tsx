import { requirePageAccess } from '@/lib/require-page-access'
import { getCashierInvoices } from '@/lib/staff-invoices'
import { OwnerInvoiceBoard } from '@/components/owner/owner-invoice-board'
import { getOwnerInvoiceDebts } from '@/lib/staff-invoice-debts'

export const dynamic = 'force-dynamic'

export default async function OwnerInvoicesPage() {
  const session = await requirePageAccess('/owner/invoices')
  const [invoices, debtWorkspace] = await Promise.all([getCashierInvoices(session), getOwnerInvoiceDebts(session)])
  return (
    <div className="min-h-dvh bg-background p-2 sm:p-3">
      <OwnerInvoiceBoard invoices={invoices} debtWorkspace={debtWorkspace} session={{ role: session.role, name: session.name ?? '', branchId: session.branchId ?? null }} />
    </div>
  )
}
