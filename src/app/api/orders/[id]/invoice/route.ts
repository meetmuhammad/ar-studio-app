import { NextRequest } from 'next/server'
import { handleInvoiceDownload } from '@/lib/whatsapp/order-invoice'

// pdf-lib needs Node (not the edge runtime).
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/orders/[id]/invoice
 *
 * The order's current branded PDF invoice (the one WhatsApp sends), as an
 * attachment named Invoice-<order number>.pdf. Admin only: 401 without a
 * valid token, 403 for staff, 404 for an order outside the caller's
 * businesses. Logic and tests: src/lib/whatsapp/order-invoice.ts.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return handleInvoiceDownload(request, id)
}
