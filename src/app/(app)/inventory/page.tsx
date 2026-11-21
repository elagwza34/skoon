import { requirePageAccess } from '@/lib/require-page-access'
import { getStaffInventory } from '@/lib/staff-inventory'
import { hasPermission, ROLE } from '@/lib/authz'
import { InventoryBoard } from '@/components/inventory/inventory-board'
import { StockCountBoard } from '@/components/inventory/stock-count-board'
import { AccountabilityBoard } from '@/components/inventory/accountability-board'
import { WasteBoard } from '@/components/inventory/waste-board'
import { prisma } from '@/lib/prisma'
import { canManageProductRecipe } from '@/lib/product-recipe-input'
import { InventoryWorkspace } from '@/components/inventory/inventory-workspace'

export const dynamic = 'force-dynamic'

/**
 * Inventory — server component. Real stock levels + movement history.
 * Manager+ may record movements (server-side branch-scoped). Branch-scoped read.
 */
export default async function InventoryPage() {
  const session = await requirePageAccess('/inventory')

  const { items, movements, batches } = await getStaffInventory(session)
  const canManage = session.role === ROLE.OWNER || hasPermission(session.permissions, 'inventory.manage')
  const createBranches = canManageProductRecipe(session.role, session.permissions)
    ? await prisma.cafeBranch.findMany({
      where: { isActive: true, ...(session.role !== ROLE.OWNER ? { id: BigInt(session.branchId ?? '0') } : {}) },
      orderBy: { name: 'asc' }, select: { id: true, name: true },
    }) : []
  const branches = createBranches.map(branch => ({ id: branch.id.toString(), name: branch.name }))
  return <InventoryWorkspace
    stock={<InventoryBoard items={items} movements={movements} batches={batches} canManage={canManage} createBranches={branches} />}
    waste={<><WasteBoard items={items} canManage={canManage} />{canManage && (
      <details className="mt-4 rounded-xl border border-border bg-card">
        <summary className="cursor-pointer p-3 font-medium">مساءلة الهدر والإعفاءات</summary>
        <AccountabilityBoard canManage />
      </details>
    )}</>}
    counts={<StockCountBoard canManage={canManage} branchId={session.branchId} branches={branches} />}
  />
}
