/**
 * Server entry point: notify WhatsApp about a payment that was just added.
 * Used by POST /api/notifications/payment-whatsapp (web app) and by
 * POST /api/payments (mobile / external clients). Server only: it reads with
 * the service-role client, so callers must authorize first (admin, member of
 * the payment's business) and pass the allowed business ids.
 *
 * Everything is loaded here from the database by payment id. Amounts, phone
 * numbers and names from a client are never used.
 *
 * DUPLICATE GUARD (best effort, documented in docs/WHATSAPP_SETUP.md):
 *   1. By design each payment has ONE trigger: the web app records payments
 *      with the record_payment RPC and then calls the notification endpoint;
 *      the mobile app calls POST /api/payments, which notifies itself and is
 *      never followed by the endpoint.
 *   2. Only fresh payments are notified (created within FRESH_PAYMENT_MS), so
 *      replaying the endpoint for an old payment sends nothing.
 *   3. An in-memory claim per payment id drops repeats that reach the same
 *      server instance. It is NOT reliable on serverless (instances do not
 *      share memory); a real exactly-once guarantee needs a log table with a
 *      unique payment id, see the setup doc. No table is created here.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminSupabaseClient } from '../supabase'
import { readWhatsAppConfig } from './config'
import { buildInvoiceData, type InvoiceData, type RawOrderRow, type RawPaymentRow } from './invoice-data'
import { consoleLogger, sendPaymentNotifications, type NotificationResult } from './payment-notification'

/** A payment older than this is not notified (replay / late duplicate). */
export const FRESH_PAYMENT_MS = 15 * 60 * 1000
const CLAIM_TTL_MS = 60 * 60 * 1000

const claims = new Map<string, number>()

/** Claim a payment id for sending; false if this instance already did. */
export function claimPayment(paymentId: string, now = Date.now()): boolean {
  for (const [id, expires] of claims) if (expires <= now) claims.delete(id)
  if (claims.has(paymentId)) return false
  claims.set(paymentId, now + CLAIM_TTL_MS)
  return true
}

export function releasePayment(paymentId: string): void {
  claims.delete(paymentId)
}

export interface LoadedPayment {
  businessId: string
  createdAt: string | null
  data: InvoiceData
}

const PAYMENT_SELECT = `
  id, order_id, business_id, amount, payment_method, payment_date, notes, created_at,
  order:orders(
    order_number, status, created_at, booking_date, delivery_date, comments,
    total_amount, advance_paid,
    customers(name, phone, address),
    order_items(order_type, description, created_at)
  )
`

type PaymentWithOrder = RawPaymentRow & {
  order_id: string
  business_id: string
  created_at: string | null
  order: RawOrderRow | null
}

export async function loadPaymentForNotification(
  paymentId: string,
  supabase: SupabaseClient = createAdminSupabaseClient()
): Promise<LoadedPayment | null> {
  const { data: payment, error } = await supabase
    .from('payments')
    .select(PAYMENT_SELECT)
    .eq('id', paymentId)
    .maybeSingle<PaymentWithOrder>()
  if (error) throw new Error(`load payment: ${error.message}`)
  if (!payment || !payment.order) return null

  const { data: orderPayments, error: listError } = await supabase
    .from('payments')
    .select('id, amount, payment_method, payment_date, notes, created_at')
    .eq('order_id', payment.order_id)
    .eq('business_id', payment.business_id)
    .order('payment_date', { ascending: true })
    .order('created_at', { ascending: true })
  if (listError) throw new Error(`load order payments: ${listError.message}`)

  return {
    businessId: payment.business_id,
    createdAt: payment.created_at,
    data: buildInvoiceData(payment.order, payment, (orderPayments ?? []) as RawPaymentRow[]),
  }
}

export type NotifyOutcome = NotificationResult | { status: 'not_found'; reason: string; admin: []; customer: null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Load the payment, check it is in one of `businessIds`, apply the duplicate
 * guard and send. Never throws.
 */
export async function notifyPaymentWhatsApp(
  paymentId: string,
  opts: { businessIds: string[]; source: 'web' | 'api' }
): Promise<NotifyOutcome> {
  const log = consoleLogger
  const config = readWhatsAppConfig()
  const tag = `payment ${paymentId} (${opts.source})`
  const notFound = (reason: string): NotifyOutcome => ({ status: 'not_found', reason, admin: [], customer: null })

  // Disabled: no database work, one log line.
  if (!config.enabled) {
    log.info(`${tag}: WhatsApp disabled (WHATSAPP_ENABLED is not 'true'), nothing sent`)
    return { status: 'disabled', admin: [], customer: null }
  }
  if (!UUID.test(paymentId)) return notFound('invalid payment id')

  let loaded: LoadedPayment | null
  try {
    loaded = await loadPaymentForNotification(paymentId)
  } catch (error) {
    log.error(`${tag}: ${(error as Error)?.message ?? String(error)}`)
    return { status: 'failed', reason: 'could not load payment', admin: [], customer: null }
  }
  // A payment of a business the caller is not a member of is "not found".
  if (!loaded || !opts.businessIds.includes(loaded.businessId)) return notFound('payment not found')

  const created = loaded.createdAt ? new Date(loaded.createdAt).getTime() : NaN
  if (Number.isFinite(created) && Date.now() - created > FRESH_PAYMENT_MS) {
    log.info(`${tag}: payment is older than ${FRESH_PAYMENT_MS / 60000} minutes, not notified (replay guard)`)
    return { status: 'skipped', reason: 'payment is not new', admin: [], customer: null }
  }

  if (!claimPayment(paymentId)) {
    log.info(`${tag}: already notified by this server instance, skipped (duplicate guard)`)
    return { status: 'skipped', reason: 'already notified', admin: [], customer: null }
  }

  const result = await sendPaymentNotifications(loaded.data, { config, log })
  // Nothing went out: let a later attempt (e.g. after fixing config) try again.
  if (result.status === 'failed' || result.status === 'not_configured') releasePayment(paymentId)
  return result
}
