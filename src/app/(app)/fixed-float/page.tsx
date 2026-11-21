import { requirePageAccess } from '@/lib/require-page-access'
import { getFixedFloatBoard } from '@/lib/staff-float'
import { FixedFloatBoard } from '@/components/fixed-float/fixed-float-board'
import { CashBranchSelector } from '@/components/fixed-float/cash-branch-selector'
import { prisma } from '@/lib/prisma'
export const dynamic = 'force-dynamic'

export default async function FixedFloatPage({ searchParams }: { searchParams: Promise<{ branchId?: string }> }) {
  const session = await requirePageAccess('/fixed-float')
  const { branchId } = await searchParams
  const branches = await prisma.cafeBranch.findMany({
    where: { isActive: true, ...(session.branchId ? { id: BigInt(session.branchId) } : {}) },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true },
  })
  const branch = branches.find(item => item.id.toString() === (session.branchId ?? branchId))
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">العهدة الثابتة{branch ? ` · ${branch.name}` : ''}</h1>
      {session.role === 'owner' && !session.branchId ? (
        <CashBranchSelector action="/fixed-float" label="فرع العهدة الثابتة" branches={branches} branchId={branch?.id.toString()} />
      ) : null}
      {branch ? <FixedFloatBoard key={branch.id.toString()} board={await getFixedFloatBoard(session, branch.id.toString())} />
        : <p role="status">{!branches.length ? 'لا يوجد فرع نشط متاح' : branchId ? 'الفرع غير متاح. اختر فرعًا نشطًا.' : 'اختر الفرع لعرض العهدة الثابتة.'}</p>}
    </div>
  )
}
