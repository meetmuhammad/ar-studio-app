/**
 * Locks the admin invoice actions on the order page (order-invoice.ts):
 * GET /api/orders/[id]/invoice and POST /api/orders/[id]/invoice/whatsapp.
 * Who may call them, the current figures, and that WhatsApp sends to the
 * customer only. Auth, Supabase and Meta are faked; nothing reaches the network.
 * Run: node --import tsx --test src/lib/whatsapp/order-invoice.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AuthUser } from '../api-auth'
import type { WhatsAppConfig } from './config'
import type { FetchLike } from './cloud-api'
import type { InvoiceData, RawOrderRow } from './invoice-data'
import type { Logger } from './payment-notification'
import type { InvoiceRouteDeps } from './order-invoice'

// ../supabase creates its clients on import and needs these to be set.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'https://placeholder.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'placeholder'
const mod = () => import('./order-invoice')

const ORDER_ID = '11111111-1111-4111-8111-111111111111'
const BUSINESS = '22222222-2222-4222-8222-222222222222'
const OTHER_BUSINESS = '33333333-3333-4333-8333-333333333333'
const TOKEN = 'EAAG-secret-test-token'

type OrderRow = RawOrderRow & { id: string; business_id: string }
type PaymentRow = {
  id: string
  order_id: string
  business_id: string
  amount: number | string
  payment_method: string
  payment_date: string
  notes: string | null
  created_at: string
}

function orderRow(overrides: Partial<OrderRow> = {}): OrderRow {
  return {
    id: ORDER_ID,
    business_id: BUSINESS,
    order_number: 'AR-00263',
    status: 'In Process',
    created_at: '2026-12-01T10:00:00Z',
    booking_date: '2026-12-01',
    delivery_date: '2027-01-15',
    comments: null,
    total_amount: '150000.00',
    advance_paid: '50000.00',
    payment_method: 'cash',
    customers: { name: 'Test Customer', phone: '0300 1234567', address: null },
    order_items: [{ order_type: 'barat', description: 'Sherwani', created_at: '2026-12-01T10:00:00Z' }],
    ...overrides,
  }
}

const payment = (id: string, amount: number, date: string, createdAt: string): PaymentRow => ({
  id,
  order_id: ORDER_ID,
  business_id: BUSINESS,
  amount,
  payment_method: 'bank',
  payment_date: date,
  notes: null,
  created_at: createdAt,
})

// Stored out of order on purpose: the fake sorts like Postgres would.
const PAYMENTS = [
  payment('pay-late-created', 20000, '2026-12-20', '2026-12-20T15:00:00Z'),
  payment('pay-first', 10000, '2026-12-10', '2026-12-10T09:00:00Z'),
  payment('pay-early-created', 30000, '2026-12-20', '2026-12-20T09:00:00Z'),
]

/** orders: select/eq/maybeSingle. payments: select/eq/order, awaited. */
function fakeSupabase(order: OrderRow | null, payments: PaymentRow[] = []) {
  const stats = { reads: 0 }
  const client = {
    from(table: string) {
      const filters: [string, unknown][] = []
      const sorts: [string, boolean][] = []
      const matches = (row: Record<string, unknown>) => filters.every(([k, v]) => row[k] === v)
      const query = {
        select() { return query },
        eq(key: string, value: unknown) { filters.push([key, value]); return query },
        order(key: string, opts: { ascending: boolean }) { sorts.push([key, opts.ascending]); return query },
        async maybeSingle() {
          stats.reads++
          assert.equal(table, 'orders')
          const hit = order && matches(order as unknown as Record<string, unknown>)
          return { data: hit ? structuredClone(order) : null, error: null }
        },
        then(resolve: (v: { data: PaymentRow[]; error: null }) => void) {
          stats.reads++
          assert.equal(table, 'payments')
          const rows = payments.filter((p) => matches(p as unknown as Record<string, unknown>))
          rows.sort((a, b) => {
            for (const [key, asc] of sorts) {
              const c = String(a[key as keyof PaymentRow]).localeCompare(String(b[key as keyof PaymentRow]))
              if (c) return asc ? c : -c
            }
            return 0
          })
          resolve({ data: structuredClone(rows), error: null })
        },
      }
      return query
    },
  }
  return { supabase: client as unknown as SupabaseClient, stats }
}

const config = (overrides: Partial<WhatsAppConfig> = {}): WhatsAppConfig => ({
  enabled: true,
  accessToken: TOKEN,
  phoneNumberId: '1234567890',
  apiVersion: 'v21.0',
  adminPhones: '+923001112223',
  adminTemplateName: 'payment_received_admin',
  customerTemplateName: 'payment_invoice_customer_v2',
  templateLang: 'en',
  notifyMode: 'fully_paid',
  timeoutMs: 1000,
  ...overrides,
})

const ADMIN: AuthUser = { id: 'admin-1', email: 'admin@example.com', role: 'admin' }
const STAFF: AuthUser = { id: 'staff-1', email: 'staff@example.com', role: 'staff' }

interface Message {
  to: string
  template: { name: string; components: { type: string; parameters: { text?: string; document?: { filename: string } }[] }[] }
}

interface SetupOptions {
  order?: OrderRow | null
  payments?: PaymentRow[]
  user?: AuthUser | null
  businessIds?: string[]
  config?: WhatsAppConfig
  meta?: 'ok' | 'down' | 'error'
}

async function setup(options: SetupOptions = {}) {
  const { releaseOrderInvoice } = await mod()
  releaseOrderInvoice(ORDER_ID)
  const { supabase, stats } = fakeSupabase(options.order === undefined ? orderRow() : options.order, options.payments ?? [])
  const calls: string[] = []
  const messages: Message[] = []
  const pdfs: InvoiceData[] = []
  const logs: string[] = []
  const log: Logger = { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) }
  const fetch: FetchLike = async (url, init) => {
    calls.push(url)
    if (options.meta === 'down') throw new TypeError('fetch failed')
    if (options.meta === 'error') {
      return Response.json({ error: { message: 'Template name does not exist', code: 132001 } }, { status: 400 })
    }
    if (url.endsWith('/media')) return Response.json({ id: 'media-1' })
    messages.push(JSON.parse(String(init?.body)))
    return Response.json({ messages: [{ id: 'wamid.1' }] })
  }
  const deps: InvoiceRouteDeps = {
    getUser: async () => (options.user === undefined ? ADMIN : options.user),
    getBusinessIds: async () => options.businessIds ?? [BUSINESS],
    supabase,
    config: options.config ?? config(),
    fetch,
    log,
    generatePdf: async (data) => { pdfs.push(data); return new Uint8Array([37, 80, 68, 70, 45]) },
  }
  const request = () => new Request(`http://localhost/api/orders/${ORDER_ID}/invoice`, { headers: { authorization: 'Bearer t' } })
  return {
    deps, stats, calls, messages, pdfs, logs,
    download: async (orderId = ORDER_ID, extra: Partial<InvoiceRouteDeps> = {}) =>
      (await mod()).handleInvoiceDownload(request(), orderId, { ...deps, ...extra }),
    send: async (orderId = ORDER_ID) => (await mod()).handleInvoiceWhatsApp(request(), orderId, deps),
  }
}

const json = async (response: Response) => (await response.json()) as Record<string, unknown>
const bodyParams = (m: Message) => m.template.components.find((c) => c.type === 'body')?.parameters.map((p) => p.text)

// ---------------------------------------------------------------- access

test('unauthenticated: 401 on both routes, nothing read or sent', async () => {
  const s = await setup({ user: null })
  assert.equal((await s.download()).status, 401)
  assert.equal((await s.send()).status, 401)
  assert.equal(s.stats.reads, 0)
  assert.equal(s.calls.length, 0)
})

test('unauthenticated with the real lookup: a request without a token is 401', async () => {
  const { handleInvoiceDownload, handleInvoiceWhatsApp } = await mod()
  const bare = () => new Request(`http://localhost/api/orders/${ORDER_ID}/invoice`)
  assert.equal((await handleInvoiceDownload(bare(), ORDER_ID)).status, 401)
  assert.equal((await handleInvoiceWhatsApp(bare(), ORDER_ID)).status, 401)
})

test('staff: 403 on both routes, nothing read or sent', async () => {
  const s = await setup({ user: STAFF, payments: PAYMENTS })
  const download = await s.download()
  assert.equal(download.status, 403)
  assert.match(String((await json(download)).error), /Forbidden/)
  assert.equal((await s.send()).status, 403)
  assert.equal(s.stats.reads, 0)
  assert.equal(s.calls.length, 0)
})

test('an order of another business, an unknown order and a bad id are 404', async () => {
  const other = await setup({ businessIds: [OTHER_BUSINESS], payments: PAYMENTS })
  assert.equal((await other.download()).status, 404)
  assert.equal((await other.send()).status, 404)
  assert.equal(other.calls.length, 0)

  assert.equal((await (await setup({ order: null })).download()).status, 404)
  assert.equal((await (await setup()).send('not-a-uuid')).status, 404)
  assert.equal((await (await setup({ businessIds: [] })).download()).status, 403)
})

// ---------------------------------------------------------------- download

test('admin download: the current invoice PDF as an attachment', async () => {
  const s = await setup({ payments: PAYMENTS })
  const response = await s.download()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/pdf')
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="Invoice-AR-00263.pdf"')
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('latin1'), '%PDF-')

  const data = s.pdfs[0]
  assert.equal(data.totalAmount, 150000)
  assert.equal(data.advancePaid, 50000)
  assert.equal(data.payments.length, 3)
  assert.equal(data.totalPaid, 110000) // 50,000 advance + 10,000 + 20,000 + 30,000
  assert.equal(data.balance, 40000)
  assert.equal(data.payment.id, 'pay-late-created', 'latest by payment_date, then created_at')
  assert.equal(s.calls.length, 0, 'download never calls Meta')
})

test('admin download renders the real branded PDF', async () => {
  const s = await setup({ payments: PAYMENTS })
  const { generateInvoicePdf } = await import('./invoice-pdf')
  const response = await s.download(ORDER_ID, { generatePdf: (d) => generateInvoicePdf(d) })
  assert.equal(response.status, 200)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-')
  assert.equal(response.headers.get('content-length'), String(bytes.length))
})

test('download works for an order with no payment and no advance', async () => {
  const s = await setup({ order: orderRow({ advance_paid: 0 }) })
  assert.equal((await s.download()).status, 200)
  assert.equal(s.pdfs[0].totalPaid, 0)
  assert.equal(s.pdfs[0].balance, 150000)
})

// ---------------------------------------------------------------- WhatsApp

test('admin send: customer template only, latest payment and current balance, masked recipient', async () => {
  const s = await setup({ payments: PAYMENTS })
  const response = await s.send()
  assert.equal(response.status, 200)
  assert.deepEqual(await json(response), { status: 'sent', recipient: '+92*******567', messageId: 'wamid.1' })

  assert.equal(s.messages.length, 1, 'exactly one message')
  const [message] = s.messages
  assert.equal(message.to, '923001234567')
  assert.equal(message.template.name, 'payment_invoice_customer_v2')
  assert.equal(message.template.components[0].type, 'header')
  assert.equal(message.template.components[0].parameters[0].document?.filename, 'Invoice-AR-00263.pdf')
  assert.deepEqual(bodyParams(message), ['Test Customer', 'AR-00263', 'PKR 20,000', 'PKR 40,000'])

  // No admin alert, even with the admin number and template configured.
  assert.ok(!s.messages.some((m) => m.template.name === 'payment_received_admin'))
  assert.ok(!s.messages.some((m) => m.to === '923001112223'))
  assert.equal(s.calls.filter((u) => u.endsWith('/messages')).length, 1)
  // WHATSAPP_NOTIFY_MODE=fully_paid does not block an explicit send.
  assert.equal(s.pdfs[0].balance, 40000)
})

test('admin send with only an advance: amount paid is the advance', async () => {
  const s = await setup()
  assert.equal((await s.send()).status, 200)
  assert.deepEqual(bodyParams(s.messages[0]), ['Test Customer', 'AR-00263', 'PKR 50,000', 'PKR 100,000'])
})

test('no payment and no advance: 409 with a clear message, nothing sent', async () => {
  for (const advance_paid of [0, null, '0.00']) {
    const s = await setup({ order: orderRow({ advance_paid }) })
    const response = await s.send()
    assert.equal(response.status, 409)
    assert.equal((await json(response)).error, 'This order has no payment yet')
    assert.equal(s.calls.length, 0)
  }
})

test('missing or invalid customer phone: 422 with a clear message, nothing sent', async () => {
  for (const phone of [null, '', '12345', 'call the shop', '+92 21 1234567']) {
    const s = await setup({ order: orderRow({ customers: { name: 'No Phone', phone, address: null } }), payments: PAYMENTS })
    const response = await s.send()
    assert.equal(response.status, 422, String(phone))
    assert.equal((await json(response)).error, 'Customer has no valid WhatsApp phone number')
    assert.equal(s.calls.length, 0)
  }
})

test('disabled or not configured: 503 with the reason, nothing sent', async () => {
  const off = await setup({ config: config({ enabled: false }), payments: PAYMENTS })
  const offResponse = await off.send()
  assert.equal(offResponse.status, 503)
  assert.match(String((await json(offResponse)).error), /disabled/)

  const noToken = await setup({ config: config({ accessToken: '' }), payments: PAYMENTS })
  const noTokenResponse = await noToken.send()
  assert.equal(noTokenResponse.status, 503)
  assert.match(String((await json(noTokenResponse)).error), /WHATSAPP_ACCESS_TOKEN/)

  const noTemplate = await setup({ config: config({ customerTemplateName: '' }), payments: PAYMENTS })
  const noTemplateResponse = await noTemplate.send()
  assert.equal(noTemplateResponse.status, 503)
  assert.match(String((await json(noTemplateResponse)).error), /customer template/)

  assert.equal(off.calls.length + noToken.calls.length + noTemplate.calls.length, 0)
})

test('Meta failure: 502 with the reason, token never exposed, retry allowed', async () => {
  for (const meta of ['down', 'error'] as const) {
    const s = await setup({ meta, payments: PAYMENTS })
    const response = await s.send()
    assert.equal(response.status, 502, meta)
    const error = String((await json(response)).error)
    assert.match(error, /WhatsApp could not send the invoice/)
    if (meta === 'error') assert.match(error, /Template name does not exist/)
    assert.ok(!error.includes(TOKEN))
    assert.ok(!s.logs.join('\n').includes(TOKEN))
    s.deps.fetch = async (url) =>
      url.endsWith('/media') ? Response.json({ id: 'media-1' }) : Response.json({ messages: [{ id: 'wamid.2' }] })
    assert.equal((await s.send()).status, 200, 'a failed send does not block the next attempt')
  }
})

test('double click: simultaneous sends for one order send once', async () => {
  const s = await setup({ payments: PAYMENTS })
  const statuses = (await Promise.all([s.send(), s.send(), s.send()])).map((r) => r.status).sort()
  assert.deepEqual(statuses, [200, 429, 429])
  assert.equal(s.messages.length, 1)

  const { claimOrderInvoice, CLAIM_MS } = await mod()
  assert.equal(claimOrderInvoice(ORDER_ID, Date.now() + CLAIM_MS + 1), true, 'the guard expires')
})
