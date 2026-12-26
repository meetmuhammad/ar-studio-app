import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-auth'
import { getMemberships } from '@/lib/business-context'
import { notifyPaymentWhatsApp } from '@/lib/whatsapp/notify-payment'

// pdf-lib and the Meta upload need Node (not the edge runtime). Sending can
// take a PDF upload plus two Meta calls, each with its own 10 s timeout.
export const runtime = 'nodejs'
export const maxDuration = 30

/**
 * POST /api/notifications/payment-whatsapp  { paymentId }
 *
 * Sends the WhatsApp notifications for a payment that was just ADDED (the web
 * app calls it, fire-and-forget, after record_payment succeeds; edits never
 * call it). Admin only, like adding a payment: 401 without a valid token,
 * 403 for staff. Only the payment id is read from the body; everything else
 * is loaded server-side. A payment outside the caller's businesses is 404.
 *
 * WhatsApp outcomes (sent, disabled, not configured, skipped, failed) are all
 * 200 with a `status`: they are not errors of this request, and the payment is
 * already saved either way. See docs/WHATSAPP_SETUP.md.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth instanceof NextResponse) return auth

  let paymentId: unknown
  try {
    paymentId = ((await request.json()) as { paymentId?: unknown })?.paymentId
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  if (typeof paymentId !== 'string' || !paymentId.trim()) {
    return NextResponse.json({ error: 'paymentId is required' }, { status: 400 })
  }

  let businessIds: string[]
  try {
    businessIds = (await getMemberships(auth.user.id)).map((b) => b.id)
  } catch (error) {
    console.error('[whatsapp] notification route:', error)
    return NextResponse.json({ error: 'Failed to resolve business access' }, { status: 500 })
  }
  if (businessIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden - No business access' }, { status: 403 })
  }

  const result = await notifyPaymentWhatsApp(paymentId.trim(), { businessIds, source: 'web' })
  if (result.status === 'not_found') {
    return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
  }
  return NextResponse.json(result, { status: 200 })
}
