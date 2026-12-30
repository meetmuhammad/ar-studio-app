import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/api-auth'
import { getMemberships } from '@/lib/business-context'
import { notifyOrderAdvanceWhatsApp } from '@/lib/whatsapp/notify-order-advance'

// As in ../payment-whatsapp: Node for the PDF, time for the Meta calls.
export const runtime = 'nodejs'
export const maxDuration = 30

/**
 * POST /api/notifications/order-advance-whatsapp  { orderId }
 *
 * Sends the WhatsApp notifications for an order that was just CREATED with an
 * advance (the web app calls it, fire-and-forget, after create_order). Admin
 * or staff, because both create orders; the order must be in one of the
 * caller's businesses (else 404). Only the id is read from the body. Orders
 * that are not new, were edited, have no advance or were already notified are
 * `skipped`, so calling it again sends nothing.
 *
 * WhatsApp outcomes are all 200 with a `status`. See docs/WHATSAPP_SETUP.md.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request)
  if (auth instanceof NextResponse) return auth

  let orderId: unknown
  try {
    orderId = ((await request.json()) as { orderId?: unknown } | null)?.orderId
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  if (typeof orderId !== 'string' || !orderId.trim()) {
    return NextResponse.json({ error: 'orderId is required' }, { status: 400 })
  }

  let businessIds: string[]
  try {
    businessIds = (await getMemberships(auth.user.id)).map((b) => b.id)
  } catch (error) {
    console.error('[whatsapp] order notification route:', error)
    return NextResponse.json({ error: 'Failed to resolve business access' }, { status: 500 })
  }
  if (businessIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden - No business access' }, { status: 403 })
  }

  const result = await notifyOrderAdvanceWhatsApp(orderId.trim(), { businessIds, source: 'web' })
  if (result.status === 'not_found') {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  }
  return NextResponse.json(result, { status: 200 })
}
