import { authFetch } from './auth-fetch'

/**
 * Browser side: ask the server to send the WhatsApp notifications for a
 * payment that was just ADDED (POST /api/notifications/payment-whatsapp).
 *
 * Fire-and-forget by contract: returns nothing, never throws, never awaits
 * anything the caller waits on, and shows no error. The payment is already
 * saved; WhatsApp is a side effect the server logs. `keepalive` lets the
 * request finish if the user navigates away right after saving.
 */
export function notifyPaymentWhatsApp(paymentId: string | null | undefined): void {
  if (!paymentId) return
  try {
    void authFetch('/api/notifications/payment-whatsapp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentId }),
      keepalive: true,
    }).catch(() => {
      // Ignored on purpose: see above.
    })
  } catch {
    // Ignored on purpose: see above.
  }
}
