import { authFetch } from './auth-fetch'

/**
 * Browser side: ask the server to send the WhatsApp notifications for an order
 * that was just CREATED with an advance
 * (POST /api/notifications/order-advance-whatsapp). No advance, no request.
 *
 * Fire-and-forget, like notifyPaymentWhatsApp: returns nothing, never throws
 * and shows no error. The order is already saved.
 */
export function notifyOrderAdvanceWhatsApp(order: { id?: unknown; advance_paid?: unknown } | null | undefined): void {
  if (typeof order?.id !== 'string' || !(Number(order.advance_paid) > 0)) return
  try {
    void authFetch('/api/notifications/order-advance-whatsapp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: order.id }),
      keepalive: true,
    }).catch(() => {
      // Ignored on purpose: see above.
    })
  } catch {
    // Ignored on purpose: see above.
  }
}
