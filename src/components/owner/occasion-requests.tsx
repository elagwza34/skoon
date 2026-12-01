import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { formatNumber } from '@/lib/format'
import { prisma } from '@/lib/prisma'

const pageSize = 20
const cairoWallTime = new Intl.DateTimeFormat('ar-EG', {
  timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short',
})

export async function OccasionRequests({ page }: { page: number }) {
  const requests = await prisma.occasionRequest.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: (page - 1) * pageSize,
    take: pageSize + 1,
  })

  return (
    <Card id="occasion-requests" className="mt-4 scroll-mt-24">
      <CardHeader><CardTitle>طلبات حجز المناسبات</CardTitle></CardHeader>
      <CardContent>
        {requests.length === 0 ? <p className="text-sm text-muted-foreground">لا توجد طلبات في هذه الصفحة.</p> : (
          <ul className="divide-y divide-border">
            {requests.slice(0, pageSize).map(request => (
              <li key={request.id.toString()} className="space-y-1 py-3 text-sm">
                <p className="break-words font-semibold">{request.occasion} · {request.name}</p>
                <p className="text-muted-foreground">
                  {cairoWallTime.format(request.scheduledAt)} بتوقيت القاهرة · {formatNumber(request.guests)} ضيف
                </p>
                <a className="inline-block text-primary underline" href={`tel:${request.phone}`} dir="ltr">{request.phone}</a>
                {request.notes && <p className="whitespace-pre-wrap break-words">{request.notes}</p>}
              </li>
            ))}
          </ul>
        )}
        {(page > 1 || requests.length > pageSize) && (
          <nav aria-label="صفحات طلبات المناسبات" className="mt-3 flex gap-4 text-sm">
            {page > 1 && <Link className="underline" href={`/owner?occasionPage=${page - 1}#occasion-requests`}>السابق</Link>}
            {requests.length > pageSize && <Link className="underline" href={`/owner?occasionPage=${page + 1}#occasion-requests`}>التالي</Link>}
          </nav>
        )}
      </CardContent>
    </Card>
  )
}
