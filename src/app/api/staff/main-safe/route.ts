import { NextResponse } from 'next/server'
import { getStaffSession } from '@/lib/session'
import {
  getMainSafeSummary,
  withdrawFromMainSafe,
  transferMainSafeToFixedFloat,
  depositToMainSafe,
  FloatError,
} from '@/lib/staff-float'

/**
 * Main Safe management — /api/staff/main-safe.
 *   GET  → balance and history (manager+)
 *   POST → { action: 'deposit', amount, reason } (owner)
 *   POST → { action: 'withdraw', amount, reason } (owner)
 *   POST → { action: 'transfer_to_fixed_float', amount, reason } (owner)
 */
export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const session = await getStaffSession()
  if (!session) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  try {
    const branchId = new URL(req.url).searchParams.get('branchId') ?? undefined
    const summary = await getMainSafeSummary(session, branchId)
    return NextResponse.json(summary, { status: 200 })
  } catch (e) {
    if (e instanceof FloatError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: 'تعذر جلب ملخص الخزنة الرئيسية' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const session = await getStaffSession()
  if (!session) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  let body: { action?: string } & Record<string, unknown>
  try {
    const input: unknown = await req.json()
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return NextResponse.json({ error: 'بيانات العملية غير صالحة' }, { status: 400 })
    }
    body = input as typeof body
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }

  try {
    const operation = body.action === 'deposit' ? depositToMainSafe
      : body.action === 'withdraw' ? withdrawFromMainSafe
      : body.action === 'transfer_to_fixed_float' ? transferMainSafeToFixedFloat
      : null
    if (!operation) return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })

    const amount = typeof body.amount === 'number' ? body.amount
      : typeof body.amount === 'string' && /^\d{1,8}(?:\.\d{1,2})?$/.test(body.amount.trim()) ? Number(body.amount)
      : NaN
    const reason = typeof body.reason === 'string' ? body.reason : ''
    if (body.branchId !== undefined && typeof body.branchId !== 'string') {
      return NextResponse.json({ error: 'اختر فرعًا صالحًا' }, { status: 400 })
    }
    const key = req.headers.get('idempotency-key') ?? (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined)
    return NextResponse.json(await operation(session, amount, reason, key, body.branchId))
  } catch (e) {
    if (e instanceof FloatError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: 'فشلت العملية' }, { status: 500 })
  }
}
