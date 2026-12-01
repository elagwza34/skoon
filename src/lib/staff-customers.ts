import { prisma } from '@/lib/prisma'
import { ROLE } from '@/lib/authz'
import { normalizeCustomerPhone } from '@/lib/customer-contact'
import type { StaffSession } from '@/lib/session'

interface CustomerRow {
  name: string
  phone: string | null
  ordersCount: number
  totalSpent: number
  lastOrderAt: Date | null
}

export async function getStaffCustomers(session: StaffSession): Promise<CustomerRow[]> {
  const isOwner = session.role === ROLE.OWNER
  if (!isOwner && !session.branchId) return []
  const branchScope = isOwner ? {} : { branchId: BigInt(session.branchId!) }

  const [groups, manualCustomers] = await Promise.all([
    prisma.order.groupBy({
      by: ['customerName', 'customerPhone'],
      where: { ...branchScope, customerName: { not: null } },
      _count: { customerName: true },
      _sum: { total: true },
      _max: { createdAt: true },
    }),
    prisma.manualCustomer.findMany({
      where: isOwner ? undefined : { deleted: true },
      select: { name: true, phone: true, deleted: true },
    }),
  ])

  const rows = new Map<string, CustomerRow>()
  const phonesByName = new Map<string, Set<string>>()
  for (const contact of [...manualCustomers, ...groups.map(group => ({ name: group.customerName, phone: group.customerPhone }))]) {
    const name = contact.name?.trim()
    const phone = normalizeCustomerPhone(contact.phone ?? '')
    if (!name || !phone) continue
    const phones = phonesByName.get(name) ?? new Set<string>()
    phones.add(phone)
    phonesByName.set(name, phones)
  }

  const deletedKeys = new Set<string>()
  for (const { name, phone, deleted } of manualCustomers) {
    const key = JSON.stringify([name, phone || null])
    if (deleted) deletedKeys.add(key)
    else rows.set(key, { name, phone, ordersCount: 0, totalSpent: 0, lastOrderAt: null })
  }

  for (const group of groups) {
    const name = group.customerName?.trim()
    if (!name) continue
    const knownPhones = phonesByName.get(name)
    const inferredPhone = knownPhones?.size === 1 ? [...knownPhones][0] : null
    const orderPhone = normalizeCustomerPhone(group.customerPhone ?? '')
    if (!orderPhone && deletedKeys.has(JSON.stringify([name, null]))) continue
    const phone = orderPhone || inferredPhone
    const key = JSON.stringify([name, phone])
    if (deletedKeys.has(key)) continue
    const row = rows.get(key) ?? { name, phone, ordersCount: 0, totalSpent: 0, lastOrderAt: null }
    row.ordersCount += group._count.customerName
    row.totalSpent += Number(group._sum.total ?? 0)
    const lastOrderAt = group._max.createdAt
    if (lastOrderAt && (!row.lastOrderAt || lastOrderAt > row.lastOrderAt)) row.lastOrderAt = lastOrderAt
    rows.set(key, row)
  }

  return [...rows.values()].sort((a, b) => b.ordersCount - a.ordersCount || a.name.localeCompare(b.name, 'ar'))
}
