/**
 * Locks the WhatsApp notifications for a new order created with an advance
 * (notify-order-advance.ts): figures, who and what is refused, and the
 * once-only claim. Supabase and Meta are faked; nothing reaches the network.
 * Run: node --import tsx --test src/lib/whatsapp/order-advance.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { WhatsAppConfig } from './config'
import { buildAdvanceInvoiceData, buildInvoiceData, type InvoiceData, type RawOrderRow } from './invoice-data'
import { generateInvoicePdf } from './invoice-pdf'
import type { FetchLike } from './cloud-api'
import type { Logger } from './payment-notification'

const ORDER_ID = '11111111-1111-4111-8111-111111111111'
const BUSINESS = '22222222-2222-4222-8222-222222222222'
const OTHER_BUSINESS = '33333333-3333-4333-8333-333333333333'

type Row = RawOrderRow & { id: string; business_id: string; created_at: string | null; updated_at: string | null }

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

function orderRow(overrides: Partial<Row> = {}): Row {
  const created = ago(2000)
  return {
    id: ORDER_ID,
    business_id: BUSINESS,
    order_number: 'ATC-00042',
    status: 'In Process',
    created_at: created,
    updated_at: created,
    booking_date: '2026-12-30',
    delivery_date: '2027-01-15',
    comments: null,
    total_amount: 150000,
    advance_paid: 50000,
    payment_method: 'cash',
    customers: { name: 'Test Customer', phone: '0300 0000000', address: null },
    order_items: [{ order_type: 'barat', description: 'Sherwani', created_at: created }],
    ...overrides,
  }
}

/** The two queries the module makes, on one row; UPDATE applies its filters atomically, as Postgres does. */
function fakeSupabase(row: Row | null, opts: { loadError?: string; claimError?: string } = {}) {
  const stats = { updates: 0, reads: 0 }
  const client = {
    from(table: string) {
      assert.equal(table, 'orders')
      const filters: [string, unknown][] = []
      let patch: Partial<Row> | null = null
      const query = {
        select() {
          if (!patch) return query
          if (opts.claimError) return Promise.resolve({ data: null, error: { message: opts.claimError } })
          const hit = row && filters.every(([k, v]) => row[k as keyof Row] === v)
          if (!hit) return Promise.resolve({ data: [], error: null })
          stats.updates++
          Object.assign(row, patch)
          return Promise.resolve({ data: [{ id: row.id }], error: null })
        },
        update(values: Partial<Row>) { patch = values; return query },
        eq(key: string, value: unknown) { filters.push([key, value]); return query },
        is(key: string, value: unknown) { filters.push([key, value]); return query },
        async maybeSingle() {
          stats.reads++
          if (opts.loadError) return { data: null, error: { message: opts.loadError } }
          const hit = row && filters.every(([k, v]) => row[k as keyof Row] === v)
          return { data: hit ? structuredClone(row) : null, error: null }
        },
      }
      return query
    },
  }
  return { supabase: client as unknown as SupabaseClient, stats }
}

const config = (overrides: Partial<WhatsAppConfig> = {}): WhatsAppConfig => ({
  enabled: true,
  accessToken: 'test-token',
  phoneNumberId: '1234567890',
  apiVersion: 'v21.0',
  adminPhones: '+923001112223',
  adminTemplateName: 'admin_template',
  customerTemplateName: 'customer_template',
  templateLang: 'en',
  notifyMode: 'every_payment',
  timeoutMs: 1000,
  ...overrides,
})

interface Options {
  config?: WhatsAppConfig
  businessIds?: string[]
  orderId?: string
  metaDown?: boolean
}

function setup(row: Row | null, dbOpts: Parameters<typeof fakeSupabase>[1] = {}) {
  const { supabase, stats } = fakeSupabase(row, dbOpts)
  const messages: { to: string; template: { name: string; components: { parameters: { text: string }[] }[] } }[] = []
  const pdfs: InvoiceData[] = []
  const log: Logger = { info() {}, warn() {}, error() {} }
  const run = async (options: Options = {}) => {
    // ../supabase creates its clients on import and needs these to be set.
    process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'https://placeholder.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'placeholder'
    const { notifyOrderAdvanceWhatsApp } = await import('./notify-order-advance')
    const fetch: FetchLike = async (url, init) => {
      if (options.metaDown) throw new TypeError('fetch failed')
      if (url.endsWith('/media')) return Response.json({ id: 'media-1' })
      messages.push(JSON.parse(String(init?.body)))
      return Response.json({ messages: [{ id: 'wamid.1' }] })
    }
    return notifyOrderAdvanceWhatsApp(
      options.orderId ?? ORDER_ID,
      { businessIds: options.businessIds ?? [BUSINESS], source: 'web' },
      {
        supabase, log, fetch,
        config: options.config ?? config(),
        generatePdf: async (data) => { pdfs.push(data); return new Uint8Array([37, 80, 68, 70]) },
      }
    )
  }
  return { run, messages, pdfs, stats }
}

test('invoice data: advance is the payment, counted once', () => {
  const data = buildAdvanceInvoiceData(orderRow({ total_amount: '150000.00', advance_paid: '50000.00' }))
  assert.equal(data.advancePaid, 50000)
  assert.equal(data.totalPaid, 50000)
  assert.equal(data.balance, 100000)
  assert.deepEqual(data.payments, [])
  assert.equal(data.payment.amount, 50000)
  assert.equal(data.payment.method, 'cash')
  assert.equal(data.payment.date, '2026-12-30')
  assert.equal(data.items.length, 1)
})

test('a later payment still lists the advance', () => {
  const payment = { id: 'pay-1', amount: 20000, payment_method: 'bank', payment_date: '2027-01-02' }
  const data = buildInvoiceData(orderRow(), payment, [payment])
  assert.equal(data.advancePaid, 50000)
  assert.equal(data.totalPaid, 70000)
  assert.equal(data.balance, 80000)
  assert.equal(data.payment.id, 'pay-1')
})

test('advance invoice renders as a PDF', async () => {
  const bytes = await generateInvoicePdf(buildAdvanceInvoiceData(orderRow()))
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString('latin1'), '%PDF-')
})

test('new order with an advance: same admin and customer templates, with the advance figures', async () => {
  const { run, messages, pdfs } = setup(orderRow())
  assert.equal((await run()).status, 'sent')
  const params = (name: string) =>
    messages.find((m) => m.template.name === name)?.template.components.at(-1)?.parameters.map((p) => p.text)
  assert.deepEqual(params('customer_template'), ['Test Customer', 'ATC-00042', 'PKR 50,000', 'PKR 100,000'])
  assert.deepEqual(params('admin_template'), [
    'ATC-00042', 'Test Customer', 'PKR 50,000', 'Cash', '30 Dec 2026', 'PKR 100,000', 'In Process',
  ])
  assert.equal(pdfs[0].items[0].description, 'Sherwani')
})

test('repeated and simultaneous calls send once', async () => {
  const { run, messages, stats } = setup(orderRow())
  const results = await Promise.all([run(), run(), run()])
  assert.deepEqual(results.map((r) => r.status).sort(), ['sent', 'skipped', 'skipped'])
  assert.equal((await run()).status, 'skipped')
  assert.equal(messages.length, 2)
  assert.equal(stats.updates, 1)
})

test('an order whose updated_at is null is claimed once too', async () => {
  const { run, messages } = setup(orderRow({ updated_at: null }))
  assert.equal((await run()).status, 'sent')
  assert.equal((await run()).status, 'skipped')
  assert.equal(messages.length, 2)
})

test('no advance, edited, old or undated orders send nothing and are not touched', async () => {
  const old = ago(6 * 60 * 1000)
  const rows: Partial<Row>[] = [
    { advance_paid: 0 },
    { advance_paid: null },
    { updated_at: new Date().toISOString() },
    { created_at: old, updated_at: old },
    { created_at: null, updated_at: null },
  ]
  for (const overrides of rows) {
    const { run, messages, stats } = setup(orderRow(overrides))
    assert.equal((await run()).status, 'skipped', JSON.stringify(overrides))
    assert.equal(messages.length, 0)
    assert.equal(stats.updates, 0)
  }
})

test('another business, an unknown order and a bad id are not found', async () => {
  assert.equal((await setup(orderRow()).run({ businessIds: [OTHER_BUSINESS] })).status, 'not_found')
  assert.equal((await setup(null).run()).status, 'not_found')
  assert.equal((await setup(orderRow()).run({ orderId: 'x' })).status, 'not_found')
})

test('disabled or unconfigured: nothing sent, order not claimed', async () => {
  const off = setup(orderRow())
  assert.equal((await off.run({ config: config({ enabled: false }) })).status, 'disabled')
  assert.equal(off.stats.reads, 0)

  const missing = setup(orderRow())
  assert.equal((await missing.run({ config: config({ accessToken: '' }) })).status, 'not_configured')
  assert.equal(missing.stats.updates, 0)
})

test('fully_paid mode: an advance sends only when it pays the whole order', async () => {
  const part = setup(orderRow())
  assert.equal((await part.run({ config: config({ notifyMode: 'fully_paid' }) })).status, 'skipped')
  assert.equal(part.stats.updates, 0)

  const full = setup(orderRow({ advance_paid: 150000 }))
  assert.equal((await full.run({ config: config({ notifyMode: 'fully_paid' }) })).status, 'sent')
})

test('database and Meta failures are reported, never thrown', async () => {
  const load = setup(orderRow(), { loadError: 'db down' })
  assert.equal((await load.run()).status, 'failed')
  const claim = setup(orderRow(), { claimError: 'db down' })
  assert.equal((await claim.run()).status, 'failed')
  assert.equal(claim.messages.length, 0)

  const meta = setup(orderRow())
  assert.equal((await meta.run({ metaDown: true })).status, 'failed')
  assert.equal((await meta.run()).status, 'skipped', 'one attempt per order')
})
