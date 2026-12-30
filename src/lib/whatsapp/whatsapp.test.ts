/**
 * Locks the WhatsApp payment notifications (src/lib/whatsapp/*): phone
 * normalization, notify mode, PDF invoice, Meta Cloud API payloads and error
 * handling. fetch is always mocked; nothing reaches the network.
 * Run: node --import tsx --test src/lib/whatsapp/whatsapp.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { maskPhone, normalizePhone, parsePhoneList, toWhatsAppRecipient } from './phone'
import { parseNotifyMode, readWhatsAppConfig, shouldNotify, type WhatsAppConfig } from './config'
import {
  buildInvoiceData,
  formatBalance,
  formatDate,
  formatPkr,
  invoiceFilename,
  templateText,
  type InvoiceData,
} from './invoice-data'
import { generateInvoicePdf, pdfText } from './invoice-pdf'
import {
  adminBodyParameters,
  buildAdminTemplateMessage,
  buildCustomerTemplateMessage,
  createWhatsAppClient,
  customerBodyParameters,
  WhatsAppApiError,
  type FetchLike,
} from './cloud-api'
import { sendPaymentNotifications, type Logger } from './payment-notification'

// ------------------------------------------------------------------ fixtures

const TOKEN = 'EAAG-secret-test-token'

const config = (overrides: Partial<WhatsAppConfig> = {}): WhatsAppConfig => ({
  enabled: true,
  accessToken: TOKEN,
  phoneNumberId: '1234567890',
  apiVersion: 'v21.0',
  adminPhones: '+923001112223',
  adminTemplateName: 'payment_received_admin',
  customerTemplateName: 'payment_invoice_customer',
  templateLang: 'en',
  notifyMode: 'every_payment',
  timeoutMs: 1000,
  ...overrides,
})

const invoice = (overrides: { total?: number; advance?: number; phone?: string | null } = {}): InvoiceData =>
  buildInvoiceData(
    {
      order_number: 'ATC-0042',
      status: 'In Process',
      created_at: '2026-12-01T10:00:00Z',
      booking_date: '2026-12-01',
      delivery_date: '2027-01-15',
      comments: 'Gold embroidery on the sleeves\nDeliver before noon',
      total_amount: overrides.total ?? 50000,
      advance_paid: overrides.advance ?? 10000,
      customers: { name: 'Ayesha Khan', phone: overrides.phone === undefined ? '0300 1234567' : overrides.phone, address: 'House 1, Lahore' },
      order_items: [
        { order_type: 'barat', description: 'Lehenga, red, size M', created_at: '2026-12-01T10:00:00Z' },
        { order_type: 'mehndi', description: 'Kurta', created_at: '2026-12-01T10:01:00Z' },
      ],
    },
    { id: 'pay-2', amount: '12000', payment_method: 'bank', payment_date: '2026-12-27', notes: null },
    [{ id: 'pay-1', amount: 5000, payment_method: 'cash', payment_date: '2026-12-10', notes: 'Second fitting' }]
  )

interface Call {
  url: string
  init: RequestInit
}

/** A fetch that answers each request from `responder` and records the calls. */
function mockFetch(responder: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fn: FetchLike = async (url, init = {}) => {
    calls.push({ url, init })
    return responder(url, init)
  }
  return { fn, calls }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const metaOk: (url: string) => Response = (url) =>
  url.endsWith('/media') ? json({ id: 'media-123' }) : json({ messages: [{ id: 'wamid.abc' }] })

function captureLog() {
  const lines: string[] = []
  const log: Logger = { info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) }
  return { log, lines }
}

const fakePdf = async () => new TextEncoder().encode('%PDF-1.7 fake')

// --------------------------------------------------------- phone numbers

test('Pakistani numbers normalize to +92 E.164', () => {
  assert.equal(normalizePhone('03001234567'), '+923001234567')
  assert.equal(normalizePhone('3001234567'), '+923001234567')
  assert.equal(normalizePhone('923001234567'), '+923001234567')
  assert.equal(normalizePhone('00923001234567'), '+923001234567')
  assert.equal(normalizePhone('+923001234567'), '+923001234567')
  assert.equal(normalizePhone(' +92 300 123-4567 '), '+923001234567')
  assert.equal(normalizePhone('0300-1234567'), '+923001234567')
  assert.equal(normalizePhone('(0300) 123 4567'), '+923001234567')
})

test('international numbers need a + or 00 prefix', () => {
  assert.equal(normalizePhone('+971501234567'), '+971501234567')
  assert.equal(normalizePhone('00447911123456'), '+447911123456')
  assert.equal(normalizePhone('971501234567'), null, 'bare non-PK number is ambiguous')
})

test('invalid or unsafe numbers are rejected, not guessed', () => {
  for (const bad of [null, undefined, '', '   ', '12345', '0300123456', '030012345678', '+92300123456', '+9230012345678',
    '+924235761234', '+0300', 'call me', '0300 1234567 / 0321 7654321', '+92-300-1234567 ext 2', '++923001234567']) {
    assert.equal(normalizePhone(bad as string), null, `expected ${JSON.stringify(bad)} to be rejected`)
  }
})

test('recipient drops the +; admin list splits, validates and dedupes', () => {
  assert.equal(toWhatsAppRecipient('+923001234567'), '923001234567')
  assert.deepEqual(parsePhoneList('+923001112223, 03001112223; 0321 4445556,bogus,'), {
    valid: ['+923001112223', '+923214445556'],
    invalid: ['bogus'],
  })
  assert.deepEqual(parsePhoneList(undefined), { valid: [], invalid: [] })
  assert.equal(maskPhone('+923001234567'), '+92*******567')
})

// --------------------------------------------------------------- config

test('only WHATSAPP_ENABLED=true enables sending; defaults apply', () => {
  assert.equal(readWhatsAppConfig({}).enabled, false)
  assert.equal(readWhatsAppConfig({ WHATSAPP_ENABLED: 'TRUE' }).enabled, false)
  assert.equal(readWhatsAppConfig({ WHATSAPP_ENABLED: '1' }).enabled, false)
  assert.equal(readWhatsAppConfig({ WHATSAPP_ENABLED: ' true ' }).enabled, true)
  const c = readWhatsAppConfig({})
  assert.equal(c.apiVersion, 'v21.0')
  assert.equal(c.templateLang, 'en')
  assert.equal(c.notifyMode, 'every_payment')
})

test('notify mode: every_payment always, fully_paid only at balance <= 0', () => {
  assert.equal(parseNotifyMode(undefined), 'every_payment')
  assert.equal(parseNotifyMode('fully_paid'), 'fully_paid')
  assert.equal(parseNotifyMode(' FULLY_PAID '), 'fully_paid')
  assert.equal(parseNotifyMode('nonsense'), 'every_payment')

  assert.equal(shouldNotify('every_payment', 23000), true)
  assert.equal(shouldNotify('every_payment', 0), true)
  assert.equal(shouldNotify('fully_paid', 23000), false)
  assert.equal(shouldNotify('fully_paid', 0.01), false)
  assert.equal(shouldNotify('fully_paid', 0), true)
  assert.equal(shouldNotify('fully_paid', -500), true)
})

// --------------------------------------------------- invoice figures/format

test('totals follow the receipt: advance + every payment', () => {
  const d = invoice()
  assert.equal(d.totalPaid, 27000)
  assert.equal(d.balance, 23000)
  assert.deepEqual(d.payments.map((p) => p.id), ['pay-1', 'pay-2'])
  assert.equal(d.payment.amount, 12000)
  assert.deepEqual(d.items.map((i) => i.type), ['barat', 'mehndi'])
})

test('money, dates and template text formatting', () => {
  assert.equal(formatPkr(12000), 'PKR 12,000')
  assert.equal(formatPkr(1234567.5), 'PKR 1,234,567.50')
  assert.equal(formatPkr(-500), 'PKR -500')
  assert.equal(formatBalance(0), 'PKR 0')
  assert.equal(formatBalance(-500), 'PKR 0 (overpaid by PKR 500)')
  assert.equal(formatDate('2026-12-27'), '27 Dec 2026')
  assert.equal(formatDate('2026-12-26T20:30:00Z'), '27 Dec 2026', 'timestamps read in Asia/Karachi')
  assert.equal(formatDate(null), 'Not set')
  assert.equal(templateText('a\nb\t\tc     d'), 'a b c d')
  assert.equal(templateText(''), '-')
  assert.equal(invoiceFilename('ATC-0042'), 'Invoice-ATC-0042.pdf')
  assert.equal(invoiceFilename('A/B 7'), 'Invoice-A-B-7.pdf')
})

// ------------------------------------------------------------------- PDF

test('PDF invoice is a real PDF', async () => {
  const bytes = await generateInvoicePdf(invoice())
  assert.ok(bytes instanceof Uint8Array)
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString('latin1'), '%PDF-')
  assert.ok(bytes.length > 1000)
})

test('PDF survives text the embedded fonts cannot encode, and many rows', async () => {
  const d = invoice()
  d.customer.name = 'عائشہ “Ayesha” Khān 😊'
  d.comments = 'x'.repeat(3000)
  d.items = Array.from({ length: 60 }, (_, i) => ({ type: 'other', description: `Item ${i} — ${'long text '.repeat(20)}` }))
  const bytes = await generateInvoicePdf(d)
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString('latin1'), '%PDF-')

  assert.equal(pdfText('“Khān” – ok…'), '"Khan" - ok...')
  assert.equal(pdfText('Café'), 'Café')
  assert.equal(pdfText('عائشہ'), '?????')
  assert.equal(pdfText('a\nb'), 'a b')
})

test('PDF fits a typical order on one page, paginates long ones and stays small', async () => {
  const pageCount = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPageCount()
  const typical = await generateInvoicePdf(invoice())
  assert.equal(await pageCount(typical), 1)

  const d = invoice()
  d.items = Array.from({ length: 40 }, (_, i) => ({ type: 'other', description: `Item ${i + 1}` }))
  d.payments = Array.from({ length: 25 }, (_, i) => ({ ...d.payment, id: `pay-${i}` }))
  const long = await generateInvoicePdf(d)
  assert.ok((await pageCount(long)) > 1)
  for (const bytes of [typical, long]) assert.ok(bytes.length < 300_000, `${bytes.length} bytes`)
})

test('PDF handles sparse, overpaid and oversized orders', async () => {
  const sparse = invoice({ phone: null })
  Object.assign(sparse, { items: [], comments: null, bookingDate: null, deliveryDate: null, orderCreatedAt: null, advancePaid: 0 })
  sparse.customer.address = null
  const oversized = invoice()
  oversized.customer.address = 'Long address, '.repeat(300)
  oversized.items = [{ type: '', description: 'word '.repeat(2000) }]
  oversized.payments = [{ ...oversized.payment, notes: 'note '.repeat(1000) }]
  for (const d of [sparse, invoice({ total: 1000 }), oversized]) {
    const bytes = await generateInvoicePdf(d)
    assert.ok((await PDFDocument.load(bytes)).getPageCount() >= 1)
  }
})

// ------------------------------------------------- Cloud API payloads

test('admin template: body parameters {{1}}..{{7}} in documented order', () => {
  const params = {
    orderNumber: 'ATC-0042',
    customerName: 'Ayesha Khan',
    amount: 'PKR 12,000',
    method: 'Bank Transfer',
    paymentDate: '27 Dec 2026',
    remainingBalance: 'PKR 23,000',
    orderStatus: 'In Process',
  }
  assert.deepEqual(adminBodyParameters(params).map((p) => p.text), [
    'ATC-0042', 'Ayesha Khan', 'PKR 12,000', 'Bank Transfer', '27 Dec 2026', 'PKR 23,000', 'In Process',
  ])
  assert.deepEqual(buildAdminTemplateMessage('923001112223', 'payment_received_admin', 'en', params), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: '923001112223',
    type: 'template',
    template: {
      name: 'payment_received_admin',
      language: { code: 'en' },
      components: [{ type: 'body', parameters: adminBodyParameters(params) }],
    },
  })
})

test('customer template: DOCUMENT header + body {{1}}..{{4}} in documented order', () => {
  const params = { customerName: 'Ayesha Khan', orderNumber: 'ATC-0042', amountPaid: 'PKR 12,000', remainingBalance: 'PKR 23,000' }
  assert.deepEqual(customerBodyParameters(params).map((p) => p.text), ['Ayesha Khan', 'ATC-0042', 'PKR 12,000', 'PKR 23,000'])
  const msg = buildCustomerTemplateMessage('923001234567', 'payment_invoice_customer', 'en', { mediaId: 'm1', filename: 'Invoice-ATC-0042.pdf' }, params)
  assert.deepEqual(msg.template.components[0], {
    type: 'header',
    parameters: [{ type: 'document', document: { id: 'm1', filename: 'Invoice-ATC-0042.pdf' } }],
  })
  assert.equal(msg.template.components[1].type, 'body')
})

test('client: media upload and message send hit the right URLs with the token', async () => {
  const { fn, calls } = mockFetch(metaOk)
  const client = createWhatsAppClient(config(), fn)
  const id = await client.uploadMedia(new Uint8Array([37, 80, 68, 70]), 'Invoice-X.pdf', 'application/pdf')
  assert.equal(id, 'media-123')
  assert.equal(calls[0].url, 'https://graph.facebook.com/v21.0/1234567890/media')
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), `Bearer ${TOKEN}`)
  const form = calls[0].init.body as FormData
  assert.equal(form.get('messaging_product'), 'whatsapp')
  assert.equal(form.get('type'), 'application/pdf')
  assert.equal((form.get('file') as File).name, 'Invoice-X.pdf')

  const sent = await client.sendMessage(buildAdminTemplateMessage('923001112223', 't', 'en', {
    orderNumber: '1', customerName: 'a', amount: 'b', method: 'c', paymentDate: 'd', remainingBalance: 'e', orderStatus: 'f',
  }))
  assert.equal(sent.messageId, 'wamid.abc')
  assert.equal(calls[1].url, 'https://graph.facebook.com/v21.0/1234567890/messages')
  assert.equal(JSON.parse(String(calls[1].init.body)).to, '923001112223')
})

test('client: Meta errors, network errors and timeouts become WhatsAppApiError', async () => {
  const metaError = createWhatsAppClient(config(), async () =>
    json({ error: { message: 'Template name does not exist', code: 132001, fbtrace_id: 'trace' } }, 400))
  await assert.rejects(metaError.sendMessage({} as never), (e: unknown) => {
    assert.ok(e instanceof WhatsAppApiError)
    assert.match(e.message, /HTTP 400 code 132001: Template name does not exist/)
    assert.equal(e.details.code, 132001)
    assert.ok(!e.message.includes(TOKEN))
    return true
  })

  const network = createWhatsAppClient(config(), async () => { throw new TypeError('fetch failed') })
  await assert.rejects(network.sendMessage({} as never), /network error: fetch failed/)

  const hanging = createWhatsAppClient(config({ timeoutMs: 30 }), (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    }))
  await assert.rejects(hanging.sendMessage({} as never), (e: unknown) => {
    assert.ok(e instanceof WhatsAppApiError)
    assert.equal(e.details.timeout, true)
    return true
  })

  const noId = createWhatsAppClient(config(), async () => json({}))
  await assert.rejects(noId.uploadMedia(new Uint8Array([1]), 'a.pdf', 'application/pdf'), /no media id/)
})

// ------------------------------------------------------ end to end (mocked)

test('every payment: admin(s) get the template, customer gets the PDF invoice', async () => {
  const { fn, calls } = mockFetch(metaOk)
  const { log, lines } = captureLog()
  const result = await sendPaymentNotifications(invoice(), {
    config: config({ adminPhones: '+923001112223, 0321 4445556' }),
    fetch: fn,
    log,
    generatePdf: fakePdf,
  })

  assert.equal(result.status, 'sent')
  assert.deepEqual(result.admin.map((a) => a.status), ['sent', 'sent'])
  assert.equal(result.customer?.status, 'sent')

  const messages = calls.filter((c) => c.url.endsWith('/messages')).map((c) => JSON.parse(String(c.init.body)))
  const admin = messages.filter((m) => m.template.name === 'payment_received_admin')
  assert.deepEqual(admin.map((m) => m.to).sort(), ['923001112223', '923214445556'])
  assert.deepEqual(admin[0].template.components[0].parameters.map((p: { text: string }) => p.text), [
    'ATC-0042', 'Ayesha Khan', 'PKR 12,000', 'Bank Transfer', '27 Dec 2026', 'PKR 23,000', 'In Process',
  ])

  const customer = messages.find((m) => m.template.name === 'payment_invoice_customer')
  assert.equal(customer.to, '923001234567')
  assert.deepEqual(customer.template.components[0].parameters[0].document, { id: 'media-123', filename: 'Invoice-ATC-0042.pdf' })
  assert.deepEqual(customer.template.components[1].parameters.map((p: { text: string }) => p.text), [
    'Ayesha Khan', 'ATC-0042', 'PKR 12,000', 'PKR 23,000',
  ])
  assert.equal(calls.filter((c) => c.url.endsWith('/media')).length, 1)
  assert.ok(lines.every((l) => !l.includes(TOKEN)))
})

test('disabled or unconfigured: nothing is sent, a clear status comes back', async () => {
  const { fn, calls } = mockFetch(metaOk)
  const { log, lines } = captureLog()
  const disabled = await sendPaymentNotifications(invoice(), { config: config({ enabled: false }), fetch: fn, log })
  assert.equal(disabled.status, 'disabled')
  assert.match(lines[0], /WHATSAPP_ENABLED/)

  const noToken = await sendPaymentNotifications(invoice(), { config: config({ accessToken: '', phoneNumberId: '' }), fetch: fn, log })
  assert.equal(noToken.status, 'not_configured')
  assert.match(noToken.reason ?? '', /WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID/)

  const noTemplates = await sendPaymentNotifications(invoice(), {
    config: config({ adminTemplateName: '', customerTemplateName: '' }), fetch: fn, log,
  })
  assert.equal(noTemplates.status, 'not_configured')
  assert.equal(calls.length, 0)
})

test('fully_paid mode: skipped while a balance is due, sent when paid off', async () => {
  const { fn, calls } = mockFetch(metaOk)
  const { log } = captureLog()
  const due = await sendPaymentNotifications(invoice(), { config: config({ notifyMode: 'fully_paid' }), fetch: fn, log, generatePdf: fakePdf })
  assert.equal(due.status, 'skipped')
  assert.equal(calls.length, 0)

  const paidOff = await sendPaymentNotifications(invoice({ total: 27000 }), {
    config: config({ notifyMode: 'fully_paid' }), fetch: fn, log, generatePdf: fakePdf,
  })
  assert.equal(paidOff.status, 'sent')
  assert.ok(calls.length > 0)
})

test('invalid customer phone: invoice skipped and logged, admin still notified', async () => {
  const { fn, calls } = mockFetch(metaOk)
  const { log, lines } = captureLog()
  const result = await sendPaymentNotifications(invoice({ phone: '12345' }), { config: config(), fetch: fn, log, generatePdf: fakePdf })
  assert.equal(result.customer?.status, 'skipped')
  assert.equal(result.admin[0].status, 'sent')
  assert.equal(result.status, 'partial')
  assert.ok(lines.some((l) => /not a valid WhatsApp number/.test(l)))
  assert.equal(calls.filter((c) => c.url.endsWith('/media')).length, 0)
})

test('Meta failures are caught: never throws, token never logged', async () => {
  const { log, lines } = captureLog()
  // Media upload fails; admin send succeeds.
  const { fn } = mockFetch((url) =>
    url.endsWith('/media')
      ? json({ error: { message: `Invalid OAuth access token ${TOKEN}`, code: 190 } }, 401)
      : json({ messages: [{ id: 'wamid.ok' }] }))
  const result = await sendPaymentNotifications(invoice(), { config: config(), fetch: fn, log, generatePdf: fakePdf })
  assert.equal(result.status, 'partial')
  assert.equal(result.customer?.status, 'failed')
  assert.ok(!JSON.stringify(result).includes(TOKEN))
  assert.ok(lines.every((l) => !l.includes(TOKEN)))

  // Everything fails, including a PDF that throws.
  const down = await sendPaymentNotifications(invoice(), {
    config: config(),
    fetch: async () => { throw new TypeError('getaddrinfo ENOTFOUND graph.facebook.com') },
    log,
    generatePdf: async () => { throw new Error('pdf broke') },
  })
  assert.equal(down.status, 'failed')
  assert.equal(down.customer?.reason, 'pdf broke')
})
