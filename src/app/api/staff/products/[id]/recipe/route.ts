import { NextResponse } from 'next/server'
import { getStaffSession } from '@/lib/session'
import { CatalogError } from '@/lib/staff-catalog'
import { getProductRecipe, saveProductRecipe } from '@/lib/staff-product-recipes'

type Params = { params: Promise<{ id: string }> }

async function handle({ params }: Params, request?: Request) {
  const session = await getStaffSession()
  if (!session) return NextResponse.json({ error: 'سجّل الدخول أولًا.' }, { status: 401 })
  const { id } = await params
  try {
    return NextResponse.json(request
      ? await saveProductRecipe(session, id, await request.json().catch(() => null))
      : await getProductRecipe(session, id))
  } catch (error) {
    if (error instanceof CatalogError) return NextResponse.json({ error: error.message }, { status: error.status })
    throw error
  }
}

export async function GET(_request: Request, context: Params) {
  return handle(context)
}

export async function PUT(request: Request, context: Params) {
  return handle(context, request)
}
