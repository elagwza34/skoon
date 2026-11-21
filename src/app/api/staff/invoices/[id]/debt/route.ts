import { NextResponse } from 'next/server'
import { getStaffSession } from '@/lib/session'
import { assignInvoiceDebt, InvoiceDebtError } from '@/lib/staff-invoice-debts'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getStaffSession()
  if (!session) return NextResponse.json({ error: 'سجّل الدخول أولًا.' }, { status: 401 })
  const { id } = await params
  try {
    const debt = await assignInvoiceDebt(session, id, await request.json().catch(() => null))
    return NextResponse.json({ debt })
  } catch (error) {
    if (error instanceof InvoiceDebtError) return NextResponse.json({ error: error.message }, { status: error.status })
    throw error
  }
}
