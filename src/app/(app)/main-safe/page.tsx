import { requirePageAccess } from '@/lib/require-page-access'
import { FloatError, getMainSafeSummary } from '@/lib/staff-float'
import { MainSafeBoard } from '@/components/main-safe/main-safe-board'
import { CashBranchSelector } from '@/components/fixed-float/cash-branch-selector'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export default async function MainSafePage({ searchParams }: { searchParams: Promise<{ branchId?: string }> }) {
  const session = await requirePageAccess('/main-safe')
  const { branchId: requestedBranch } = await searchParams
  const branches = await prisma.cafeBranch.findMany({
    where: { isActive: true, ...(session.branchId ? { id: BigInt(session.branchId) } : {}) },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true },
  })
  const branch = branches.find(item => item.id.toString() === (session.branchId ?? requestedBranch))
  let summary
  let branchError
  if (branch) {
    try {
      summary = await getMainSafeSummary(session, branch.id.toString())
    } catch (error) {
      if (!(error instanceof FloatError)) throw error
      branchError = error.message
    }
  }
  return (
    <div className="mx-auto max-w-[1200px] space-y-4">
      {session.role === 'owner' && !session.branchId ? (
        <CashBranchSelector action="/main-safe" label="فرع الخزنة الرئيسية" branches={branches} branchId={branch?.id.toString()} />
      ) : null}
      {summary && branch ? (
        <MainSafeBoard key={summary.branchId} summary={summary} branchName={branch.name} isOwner={session.role === 'owner'} />
      ) : (
        <div className="rounded-xl border bg-card p-4">
          <h1 className="text-xl font-bold">الخزنة الرئيسية</h1>
          <p className="mt-1 text-sm text-muted-foreground" role="status">
            {branchError ?? (!branches.length ? 'لا يوجد فرع نشط متاح' : requestedBranch ? 'الفرع غير متاح. اختر فرعًا نشطًا.' : 'اختر الفرع لعرض الخزنة الرئيسية.')}
          </p>
        </div>
      )}
    </div>
  )
}
