/**
 * Server entry point: notify WhatsApp about a NEW order created with an
 * advance. Used by POST /api/notifications/order-advance-whatsapp (web app)
 * and by POST /api/orders (mobile / external clients). Server only: it reads
 * with the service-role client, so callers must authenticate first (admin or
 * staff, both create orders) and pass the business ids the user belongs to.
 *
 * The advance is orders.advance_paid plus a general_ledger row, never a
 * payments row, so the payment notifications (notify-payment.ts) do not see it.
 * Everything is loaded here by order id; create_order writes the order and its
 * items in one transaction, so an order that can be read has its items.
 *
 * WHICH ORDERS SEND, AND ONLY ONCE (docs/WHATSAPP_SETUP.md, section 4):
 *   1. Only orders created within FRESH_ORDER_MS.
 *   2. Only orders untouched since creation: updated_at still equals
 *      created_at (both default to the insert's now(); every edit path sets
 *      updated_at). So an advance added or changed by an edit never sends.
 *   3. Sending first claims the order by moving updated_at, in one UPDATE that
 *      matches only while it still has the value from creation. Postgres lets
 *      exactly one caller win, across all server instances. No schema change.
 * The claim is kept when Meta fails: at most one attempt per order.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminSupabaseClient } from '../supabase'
import { readWhatsAppConfig } from './config'
import { buildAdvanceInvoiceData, type RawOrderRow } from './invoice-data'
import { consoleLogger, sendPaymentNotifications, type NotificationResult, type SendDeps } from './payment-notification'

/** An order older than this is not notified. */
export const FRESH_ORDER_MS = 5 * 60 * 1000

const ORDER_SELECT = `
  id, business_id, order_number, status, created_at, updated_at, booking_date, delivery_date, comments,
  total_amount, advance_paid, payment_method,
  customers(name, phone, address),
  order_items(order_type, description, created_at)
`

type OrderRow = RawOrderRow & {
  id: string
  business_id: string
  created_at: string | null
  updated_at: string | null
}

export type OrderAdvanceOutcome =
  | NotificationResult
  | { status: 'not_found'; reason: string; admin: []; customer: null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** True for the one caller that may send for this order (see 3. above). */
async function claimOrder(supabase: SupabaseClient, order: OrderRow): Promise<boolean> {
  const update = supabase
    .from('orders')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', order.id)
    .eq('business_id', order.business_id)
  const unclaimed = order.updated_at === null ? update.is('updated_at', null) : update.eq('updated_at', order.updated_at)
  const { data, error } = await unclaimed.select('id')
  if (error) throw new Error(`claim order: ${error.message}`)
  return (data ?? []).length === 1
}

/** Load the order, apply the rules above and send. Never throws. */
export async function notifyOrderAdvanceWhatsApp(
  orderId: string,
  opts: { businessIds: string[]; source: 'web' | 'api' },
  deps: Partial<SendDeps> & { supabase?: SupabaseClient } = {}
): Promise<OrderAdvanceOutcome> {
  const log = deps.log ?? consoleLogger
  const config = deps.config ?? readWhatsAppConfig()
  const tag = `order ${orderId} advance (${opts.source})`
  const notFound = (reason: string): OrderAdvanceOutcome => ({ status: 'not_found', reason, admin: [], customer: null })
  const skipped = (reason: string): OrderAdvanceOutcome => {
    log.info(`${tag}: ${reason}, nothing sent`)
    return { status: 'skipped', reason, admin: [], customer: null }
  }

  // Disabled: no database work, one log line.
  if (!config.enabled) {
    log.info(`${tag}: WhatsApp disabled (WHATSAPP_ENABLED is not 'true'), nothing sent`)
    return { status: 'disabled', admin: [], customer: null }
  }
  if (!UUID.test(orderId)) return notFound('invalid order id')

  try {
    const supabase = deps.supabase ?? createAdminSupabaseClient()
    const { data: order, error } = await supabase
      .from('orders')
      .select(ORDER_SELECT)
      .eq('id', orderId)
      .maybeSingle<OrderRow>()
    if (error) throw new Error(`load order: ${error.message}`)
    // An order of a business the caller is not a member of is "not found".
    if (!order || !opts.businessIds.includes(order.business_id)) return notFound('order not found')

    const data = buildAdvanceInvoiceData(order)
    if (data.advancePaid <= 0) return skipped('order has no advance')

    const age = Date.now() - new Date(order.created_at ?? NaN).getTime()
    if (!(age <= FRESH_ORDER_MS)) return skipped('order is not new')
    if (order.updated_at !== null && order.updated_at !== order.created_at) {
      return skipped('order already notified or edited since it was created')
    }

    return await sendPaymentNotifications(data, {
      config,
      log,
      fetch: deps.fetch,
      generatePdf: deps.generatePdf,
      claim: () => claimOrder(supabase, order),
    })
  } catch (error) {
    log.error(`${tag}: ${(error as Error)?.message ?? String(error)}`)
    return { status: 'failed', reason: 'could not load order', admin: [], customer: null }
  }
}
