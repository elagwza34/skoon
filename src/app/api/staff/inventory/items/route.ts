import { NextResponse } from 'next/server'
import { getStaffSession } from '@/lib/session'
import { createStockIngredient, InventoryError } from '@/lib/staff-inventory-write'

export async function POST(request: Request) {
  const session = await getStaffSession()
  if (!session) return NextResponse.json({ error: 'سجّل الدخول أولًا.' }, { status: 401 })
  try {
    return NextResponse.json(await createStockIngredient(session, await request.json().catch(() => null)), { status: 201 })
  } catch (error) {
    if (error instanceof InventoryError) return NextResponse.json({ error: error.message }, { status: error.status })
    throw error
  }
}
