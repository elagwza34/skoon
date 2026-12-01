import { requirePageAccess } from '@/lib/require-page-access'
import { getStaffCustomers } from '@/lib/staff-customers'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { formatCurrency, formatNumber, formatRelative } from '@/lib/format'
import { ROLE } from '@/lib/authz'
import { CustomerContactForm } from '@/components/customer-contact-form'
import { DeleteCustomerButton } from '@/components/owner/delete-customer-button'

export const dynamic = 'force-dynamic'

export default async function CustomersPage() {
  const session = await requirePageAccess('/customers')

  const customers = await getStaffCustomers(session)

  return (
    <Card>
      <CardHeader>
        <CardTitle>العملاء ({formatNumber(customers.length)})</CardTitle>
        <CardDescription>بيانات العملاء وسجل طلباتهم.</CardDescription>
      </CardHeader>
      <CardContent>
        {session.role === ROLE.OWNER && (
          <details className="mb-4 rounded-lg border border-border p-3">
            <summary className="cursor-pointer font-semibold">إضافة عميل جديد</summary>
            <div className="mt-3"><CustomerContactForm /></div>
          </details>
        )}
        {customers.length === 0 ? (
          <EmptyState icon="customers" title="لا يوجد عملاء بعد" description="تظهر الأسماء هنا بعد أول طلب مسجل باسم عميل." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="px-2 py-2 text-start font-medium">الاسم</th>
                  {session.role === ROLE.OWNER && <th className="px-2 py-2 text-start font-medium">رقم الهاتف</th>}
                  <th className="px-2 py-2 text-start font-medium">الطلبات</th>
                  <th className="px-2 py-2 text-start font-medium">إجمالي الإنفاق</th>
                  <th className="px-2 py-2 text-start font-medium">آخر طلب</th>
                  {session.role === ROLE.OWNER && <th className="px-2 py-2 text-start font-medium">الإجراءات</th>}
                </tr>
              </thead>
              <tbody>
                {customers.map((c) => (
                  <tr key={JSON.stringify([c.name, c.phone])} className="border-b border-border/50 last:border-0 hover:bg-accent/40">
                    <td className="px-2 py-2.5 font-medium text-foreground">{c.name}</td>
                    {session.role === ROLE.OWNER && <td className="whitespace-nowrap px-2 py-2.5 text-muted-foreground"><bdi dir="ltr">{c.phone ?? '—'}</bdi></td>}
                    <td className="px-2 py-2.5 text-muted-foreground">{formatNumber(c.ordersCount)}</td>
                    <td className="px-2 py-2.5 font-medium text-foreground">{formatCurrency(c.totalSpent)}</td>
                    <td className="px-2 py-2.5 text-muted-foreground">{c.lastOrderAt ? formatRelative(c.lastOrderAt) : '—'}</td>
                    {session.role === ROLE.OWNER && <td className="px-2 py-2.5"><DeleteCustomerButton name={c.name} phone={c.phone} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
