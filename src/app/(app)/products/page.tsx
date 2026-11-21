import { requirePageAccess } from '@/lib/require-page-access'
import { getStaffCatalog } from '@/lib/staff-catalog'
import { ROLE } from '@/lib/authz'
import { canManageProducts } from '@/lib/staff-catalog-write'
import { ProductsBoard } from '@/components/products/products-board'
import { OwnerProductsTabs } from '@/components/products/owner-products-tabs'
import { prisma } from '@/lib/prisma'
import { canManageProductRecipe } from '@/lib/product-recipe-input'

export const dynamic = 'force-dynamic'

/**
 * Products — server component. Real branch catalog from the DB.
 * Toggle = owner/manager/cashier; create/edit gated to owner/manager.
 */
export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ q?: string; selected?: string }> }) {
  const params = await searchParams
  const initialQuery = typeof params.q === 'string' ? params.q.slice(0, 60) : ''
  const selected = typeof params.selected === 'string' && /^\d+$/.test(params.selected) ? params.selected : undefined
  const session = await requirePageAccess('/products')

  const catalog = await getStaffCatalog(session)
  const canEdit = canManageProducts(session.role)
  const branches = session.role === ROLE.OWNER
    ? await prisma.cafeBranch.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    })
    : []
  const products = <ProductsBoard
      catalog={catalog}
      initialQuery={initialQuery}
      selectedProductId={selected}
      canEdit={canEdit}
      canManageRecipe={canManageProductRecipe(session.role, session.permissions)}
      canToggle={canEdit}
      canCreateCategories={canEdit}
      canManageCategories={session.role === ROLE.OWNER || session.role === ROLE.MANAGER}
      branches={branches.map((branch) => ({ id: branch.id.toString(), name: branch.name }))}
    />
  return session.role === ROLE.OWNER
    ? <OwnerProductsTabs products={products} />
    : <div className="space-y-5">{products}</div>
}

