import { NextRequest } from 'next/server'
import { handleInvoiceWhatsApp } from '@/lib/whatsapp/order-invoice'

// As in /api/notifications/payment-whatsapp: Node for the PDF, time for the
// Meta upload and send (each with its own 10 s timeout).
export const runtime = 'nodejs'
export const maxDuration = 30

/**
 * POST /api/orders/[id]/invoice/whatsapp
 *
 * Sends the order's current invoice to the customer's WhatsApp (customer
 * template with the PDF; never the admin alert). Admin only: 401 / 403 /
 * 404 as for the download. Errors carry a message the page shows as is:
 * 409 no payment or advance yet, 422 no valid customer phone, 429 just sent,
 * 503 WhatsApp disabled or not configured, 502 Meta refused or failed.
 * Success: { status: 'sent', recipient (masked), messageId }.
 * Logic and tests: src/lib/whatsapp/order-invoice.ts.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return handleInvoiceWhatsApp(request, id)
}
