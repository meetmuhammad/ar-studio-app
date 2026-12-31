/**
 * Admin actions on the order page: download the CURRENT invoice PDF, or send
 * it to the customer on WhatsApp (customer template only, never the admin
 * alert). Used by:
 *   GET  /api/orders/[id]/invoice           -> handleInvoiceDownload
 *   POST /api/orders/[id]/invoice/whatsapp  -> handleInvoiceWhatsApp
 *
 * The route files only forward to these handlers, so the whole request
 * (auth, business check, figures, Meta calls) is unit-tested with injected
 * fakes (order-invoice.test.ts).
 *
 * Access: admin only (requireAdmin: 401 without a valid token, 403 for staff),
 * and the order must belong to one of the caller's businesses (getMemberships),
 * else 404. Everything is loaded server-side by order id.
 *
 * Figures are the order's current state, as on the printed receipt:
 *   total paid = orders.advance_paid + sum(payments.amount)
 *   balance    = orders.total_amount - total paid
 * The invoice's "this payment" (and the template's amount paid) is the latest
 * payment by payment_date then created_at, or the advance if there is none.
 */
import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireAdmin, type AuthUser } from '../api-auth'
import { getMemberships } from '../business-context'
import { createAdminSupabaseClient } from '../supabase'
import type { FetchLike } from './cloud-api'
import { readWhatsAppConfig, type WhatsAppConfig } from './config'
import {
  buildAdvanceInvoiceData,
  buildInvoiceData,
  invoiceFilename,
  type InvoiceData,
  type RawOrderRow,
  type RawPaymentRow,
} from './invoice-data'
import { generateInvoicePdf } from './invoice-pdf'
import { consoleLogger, sendCustomerInvoice, type Logger } from './payment-notification'
import { maskPhone, normalizePhone } from './phone'

export interface InvoiceRouteDeps {
  /** Token-to-user lookup (default: Supabase Auth + users.role). */
  getUser?: (request: Request) => Promise<AuthUser | null>
  /** Business ids the user is a member of (default: getMemberships). */
  getBusinessIds?: (userId: string) => Promise<string[]>
  supabase?: SupabaseClient
  config?: WhatsAppConfig
  fetch?: FetchLike
  generatePdf?: (data: InvoiceData) => Promise<Uint8Array>
  log?: Logger
}

export const NO_PAYMENT_MESSAGE = 'This order has no payment yet'
export const INVALID_PHONE_MESSAGE = 'Customer has no valid WhatsApp phone number'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const ORDER_SELECT = `
  id, business_id, order_number, status, created_at, booking_date, delivery_date, comments,
  total_amount, advance_paid, payment_method,
  customers(name, phone, address),
  order_items(order_type, description, created_at)
`

type OrderRow = RawOrderRow & { id: string; business_id: string }

export interface LoadedInvoice {
  data: InvoiceData
  /** False when the order has neither a payment nor an advance. */
  hasPayment: boolean
}

/** The order's invoice as it stands now, or null if it is not in `businessIds`. */
export async function loadOrderInvoice(
  orderId: string,
  businessIds: string[],
  supabase: SupabaseClient
): Promise<LoadedInvoice | null> {
  if (!UUID.test(orderId)) return null
  const { data: order, error } = await supabase
    .from('orders')
    .select(ORDER_SELECT)
    .eq('id', orderId)
    .maybeSingle<OrderRow>()
  if (error) throw new Error(`load order: ${error.message}`)
  // An order of a business the caller is not a member of is "not found".
  if (!order || !businessIds.includes(order.business_id)) return null

  // Same ordering as notify-payment.ts: oldest first, so the last is the latest.
  const { data: rows, error: listError } = await supabase
    .from('payments')
    .select('id, amount, payment_method, payment_date, notes, created_at')
    .eq('order_id', order.id)
    .eq('business_id', order.business_id)
    .order('payment_date', { ascending: true })
    .order('created_at', { ascending: true })
  if (listError) throw new Error(`load order payments: ${listError.message}`)
  const payments = (rows ?? []) as RawPaymentRow[]

  const latest = payments.at(-1)
  if (latest) return { data: buildInvoiceData(order, latest, payments), hasPayment: true }
  // No payments: the advance is "this payment" (an advance of 0 lists nothing).
  const data = buildAdvanceInvoiceData(order)
  return { data, hasPayment: data.advancePaid > 0 }
}

const error = (message: string, status: number) => NextResponse.json({ error: message }, { status })

/** Auth, membership and load, shared by both handlers: the invoice, or the response to send. */
async function authorizeAndLoad(
  request: Request,
  orderId: string,
  deps: InvoiceRouteDeps,
  log: Logger
): Promise<LoadedInvoice | NextResponse> {
  const auth = await requireAdmin(request, deps.getUser)
  if (auth instanceof NextResponse) return auth

  let businessIds: string[]
  try {
    businessIds = deps.getBusinessIds
      ? await deps.getBusinessIds(auth.user.id)
      : (await getMemberships(auth.user.id)).map((b) => b.id)
  } catch (e) {
    log.error(`invoice route: ${(e as Error)?.message ?? String(e)}`)
    return error('Failed to resolve business access', 500)
  }
  if (businessIds.length === 0) return error('Forbidden - No business access', 403)

  try {
    const loaded = await loadOrderInvoice(orderId, businessIds, deps.supabase ?? createAdminSupabaseClient())
    return loaded ?? error('Order not found', 404)
  } catch (e) {
    log.error(`order ${orderId} invoice: ${(e as Error)?.message ?? String(e)}`)
    return error('Could not load the order', 500)
  }
}

/** GET: the current invoice PDF as an attachment. */
export async function handleInvoiceDownload(
  request: Request,
  orderId: string,
  deps: InvoiceRouteDeps = {}
): Promise<Response> {
  const log = deps.log ?? consoleLogger
  const loaded = await authorizeAndLoad(request, orderId, deps, log)
  if (loaded instanceof NextResponse) return loaded

  let pdf: Uint8Array
  try {
    pdf = await (deps.generatePdf ?? ((d) => generateInvoicePdf(d)))(loaded.data)
  } catch (e) {
    log.error(`order ${loaded.data.orderNumber} invoice PDF: ${(e as Error)?.message ?? String(e)}`)
    return error('Could not generate the invoice PDF', 500)
  }
  const filename = invoiceFilename(loaded.data.orderNumber)
  // A fresh ArrayBuffer: a Response body cannot be a shared buffer.
  const body = new Uint8Array(pdf.byteLength)
  body.set(pdf)
  return new Response(body.buffer, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(body.byteLength),
      'Cache-Control': 'no-store',
    },
  })
}

// Duplicate guard: one send per order per CLAIM_MS on this server instance
// (double click, two tabs). Best effort only, like notify-payment.ts: server
// instances do not share memory.
export const CLAIM_MS = 10_000
const claims = new Map<string, number>()

export function claimOrderInvoice(orderId: string, now = Date.now()): boolean {
  for (const [id, expires] of claims) if (expires <= now) claims.delete(id)
  if (claims.has(orderId)) return false
  claims.set(orderId, now + CLAIM_MS)
  return true
}

export function releaseOrderInvoice(orderId: string): void {
  claims.delete(orderId)
}

export interface InvoiceSendResponse {
  status: 'sent'
  recipient: string
  messageId: string | null
}

/** POST: send the current invoice to the customer's WhatsApp. */
export async function handleInvoiceWhatsApp(
  request: Request,
  orderId: string,
  deps: InvoiceRouteDeps = {}
): Promise<Response> {
  const log = deps.log ?? consoleLogger
  const loaded = await authorizeAndLoad(request, orderId, deps, log)
  if (loaded instanceof NextResponse) return loaded
  const { data, hasPayment } = loaded

  if (!hasPayment) return error(NO_PAYMENT_MESSAGE, 409)
  if (!normalizePhone(data.customer.phone)) return error(INVALID_PHONE_MESSAGE, 422)

  const config = deps.config ?? readWhatsAppConfig()
  const result = await sendCustomerInvoice(data, {
    config,
    log,
    fetch: deps.fetch,
    generatePdf: deps.generatePdf,
    claim: async () => claimOrderInvoice(orderId),
  })
  const customer = result.customer

  if (result.status === 'sent' && customer) {
    const body: InvoiceSendResponse = {
      status: 'sent',
      recipient: customer.recipient ?? maskPhone(data.customer.phone),
      messageId: customer.messageId ?? null,
    }
    return NextResponse.json(body, { status: 200 })
  }
  // Skipped with no customer result: another request holds the claim, keep it.
  const duplicate = result.status === 'skipped' && !customer
  // Otherwise nothing went out: let a retry send.
  if (!duplicate) releaseOrderInvoice(orderId)

  switch (result.status) {
    case 'disabled':
      return error('WhatsApp sending is disabled on the server (WHATSAPP_ENABLED is not true)', 503)
    case 'not_configured':
      return error(`WhatsApp is not configured on the server (${result.reason ?? 'missing settings'})`, 503)
    case 'skipped':
      if (!duplicate) return error(INVALID_PHONE_MESSAGE, 422)
      return error('This invoice was just sent. Wait a few seconds before sending it again.', 429)
    default:
      return error(`WhatsApp could not send the invoice: ${result.reason ?? 'unknown error'}`, 502)
  }
}
