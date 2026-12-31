/**
 * What happens when a payment is added, or an order is created with an
 * advance: one template message to each admin
 * number, and the PDF invoice to the customer. Pure apart from the injected
 * fetch, so it is unit-tested end to end with a mocked Meta API.
 *
 * Never throws: every failure (Meta error, network, timeout, bad number, PDF)
 * is caught, logged without the access token, and reported in the result.
 * The payment itself is already committed before this runs.
 */
import { missingCoreConfig, shouldNotify, type WhatsAppConfig } from './config'
import {
  buildAdminTemplateMessage,
  buildCustomerTemplateMessage,
  createWhatsAppClient,
  type FetchLike,
  type WhatsAppClient,
} from './cloud-api'
import {
  formatBalance,
  formatDate,
  formatPkr,
  invoiceFilename,
  paymentMethodLabel,
  type InvoiceData,
} from './invoice-data'
import { generateInvoicePdf } from './invoice-pdf'
import { maskPhone, normalizePhone, parsePhoneList, toWhatsAppRecipient } from './phone'

export type ChannelStatus = 'sent' | 'skipped' | 'failed' | 'not_configured'

export interface ChannelResult {
  status: ChannelStatus
  /** Masked number, for logs and the API response. */
  recipient?: string
  messageId?: string | null
  reason?: string
}

export type NotificationStatus = 'sent' | 'partial' | 'failed' | 'skipped' | 'disabled' | 'not_configured'

export interface NotificationResult {
  status: NotificationStatus
  reason?: string
  admin: ChannelResult[]
  customer: ChannelResult | null
}

export interface Logger {
  info: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
}

const PREFIX = '[whatsapp]'
export const consoleLogger: Logger = {
  info: (m) => console.info(`${PREFIX} ${m}`),
  warn: (m) => console.warn(`${PREFIX} ${m}`),
  error: (m) => console.error(`${PREFIX} ${m}`),
}

export interface SendDeps {
  config: WhatsAppConfig
  fetch?: FetchLike
  log?: Logger
  /** Override for tests. */
  generatePdf?: (data: InvoiceData) => Promise<Uint8Array>
  /**
   * Duplicate guard, called once after the configuration and notify-mode
   * checks and right before sending. False: someone else sent it, skip.
   */
  claim?: () => Promise<boolean>
}

/** An error message that is safe to log: never contains the token. */
function safeMessage(error: unknown, token: string): string {
  const message = error instanceof Error ? error.message : String(error)
  return token ? message.split(token).join('[redacted]') : message
}

async function sendAdmin(
  client: WhatsAppClient,
  data: InvoiceData,
  config: WhatsAppConfig,
  log: Logger
): Promise<ChannelResult[]> {
  const tag = `order ${data.orderNumber} payment ${data.payment.id}`
  if (!config.adminTemplateName || !config.adminPhones) {
    log.info(`${tag}: admin message not configured (WHATSAPP_ADMIN_PHONE / WHATSAPP_ADMIN_TEMPLATE_NAME), skipped`)
    return [{ status: 'not_configured', reason: 'admin phone or template not set' }]
  }
  const { valid, invalid } = parsePhoneList(config.adminPhones)
  const results: ChannelResult[] = invalid.map((raw) => {
    log.warn(`${tag}: invalid WHATSAPP_ADMIN_PHONE entry ${maskPhone(raw)}, skipped`)
    return { status: 'skipped', recipient: maskPhone(raw), reason: 'invalid phone number' }
  })

  const params = {
    orderNumber: data.orderNumber,
    customerName: data.customer.name,
    amount: formatPkr(data.payment.amount),
    method: paymentMethodLabel(data.payment.method),
    paymentDate: formatDate(data.payment.date),
    remainingBalance: formatBalance(data.balance),
    orderStatus: data.orderStatus,
  }

  const sent = await Promise.all(
    valid.map(async (phone): Promise<ChannelResult> => {
      const recipient = maskPhone(phone)
      try {
        const message = buildAdminTemplateMessage(toWhatsAppRecipient(phone), config.adminTemplateName, config.templateLang, params)
        const { messageId } = await client.sendMessage(message)
        log.info(`${tag}: admin message sent to ${recipient} (${messageId ?? 'no id'})`)
        return { status: 'sent', recipient, messageId }
      } catch (error) {
        const reason = safeMessage(error, config.accessToken)
        log.error(`${tag}: admin message to ${recipient} failed: ${reason}`)
        return { status: 'failed', recipient, reason }
      }
    })
  )
  return [...results, ...sent]
}

async function sendCustomer(
  client: WhatsAppClient,
  data: InvoiceData,
  config: WhatsAppConfig,
  log: Logger,
  generatePdf: (data: InvoiceData) => Promise<Uint8Array>
): Promise<ChannelResult> {
  const tag = `order ${data.orderNumber} payment ${data.payment.id}`
  if (!config.customerTemplateName) {
    log.info(`${tag}: customer message not configured (WHATSAPP_CUSTOMER_TEMPLATE_NAME), skipped`)
    return { status: 'not_configured', reason: 'customer template not set' }
  }
  const phone = normalizePhone(data.customer.phone)
  if (!phone) {
    log.warn(`${tag}: customer phone ${maskPhone(data.customer.phone)} is not a valid WhatsApp number, invoice not sent`)
    return { status: 'skipped', recipient: maskPhone(data.customer.phone), reason: 'invalid phone number' }
  }
  const recipient = maskPhone(phone)
  try {
    const pdf = await generatePdf(data)
    const filename = invoiceFilename(data.orderNumber)
    const mediaId = await client.uploadMedia(pdf, filename, 'application/pdf')
    const message = buildCustomerTemplateMessage(
      toWhatsAppRecipient(phone),
      config.customerTemplateName,
      config.templateLang,
      { mediaId, filename },
      {
        customerName: data.customer.name,
        orderNumber: data.orderNumber,
        amountPaid: formatPkr(data.payment.amount),
        remainingBalance: formatBalance(data.balance),
      }
    )
    const { messageId } = await client.sendMessage(message)
    log.info(`${tag}: invoice sent to customer ${recipient} (${messageId ?? 'no id'})`)
    return { status: 'sent', recipient, messageId }
  } catch (error) {
    const reason = safeMessage(error, config.accessToken)
    log.error(`${tag}: invoice to customer ${recipient} failed: ${reason}`)
    return { status: 'failed', recipient, reason }
  }
}

function overall(results: ChannelResult[]): NotificationStatus {
  const sent = results.filter((r) => r.status === 'sent').length
  const failed = results.filter((r) => r.status === 'failed').length
  if (sent > 0) return failed > 0 || results.some((r) => r.status === 'skipped') ? 'partial' : 'sent'
  if (failed > 0) return 'failed'
  if (results.length > 0 && results.every((r) => r.status === 'not_configured')) return 'not_configured'
  return 'skipped'
}

/** Disabled or missing the token / phone number id: the result to return, else null. */
function configProblem(config: WhatsAppConfig, log: Logger, tag: string): NotificationResult | null {
  if (!config.enabled) {
    log.info(`${tag}: WhatsApp disabled (WHATSAPP_ENABLED is not 'true'), nothing sent`)
    return { status: 'disabled', admin: [], customer: null }
  }
  const missing = missingCoreConfig(config)
  if (missing.length > 0) {
    log.warn(`${tag}: WhatsApp not configured (missing ${missing.join(', ')}), nothing sent`)
    return { status: 'not_configured', reason: `missing ${missing.join(', ')}`, admin: [], customer: null }
  }
  return null
}

export async function sendPaymentNotifications(data: InvoiceData, deps: SendDeps): Promise<NotificationResult> {
  const { config } = deps
  const log = deps.log ?? consoleLogger
  const tag = `order ${data.orderNumber} payment ${data.payment.id}`

  try {
    const problem = configProblem(config, log, tag)
    if (problem) return problem
    if (!shouldNotify(config.notifyMode, data.balance)) {
      log.info(`${tag}: WHATSAPP_NOTIFY_MODE=fully_paid and ${formatPkr(data.balance)} still due, nothing sent`)
      return { status: 'skipped', reason: 'order not fully paid (WHATSAPP_NOTIFY_MODE=fully_paid)', admin: [], customer: null }
    }

    if (deps.claim && !(await deps.claim())) {
      log.info(`${tag}: already notified, skipped (duplicate guard)`)
      return { status: 'skipped', reason: 'already notified', admin: [], customer: null }
    }

    const client = createWhatsAppClient(config, deps.fetch)
    const [admin, customer] = await Promise.all([
      sendAdmin(client, data, config, log),
      sendCustomer(client, data, config, log, deps.generatePdf ?? ((d) => generateInvoicePdf(d))),
    ])
    return { status: overall([...admin, customer]), admin, customer }
  } catch (error) {
    // Defensive: the helpers above already catch, but nothing may escape.
    const reason = safeMessage(error, config.accessToken)
    log.error(`${tag}: unexpected error: ${reason}`)
    return { status: 'failed', reason, admin: [], customer: null }
  }
}

/**
 * The customer invoice only (PDF + customer template), never the admin
 * message: an admin re-sending the current invoice from the order page.
 * WHATSAPP_NOTIFY_MODE does not apply (an explicit request, not an automatic
 * notification); the duplicate guard (`claim`) does. Never throws.
 */
export async function sendCustomerInvoice(
  data: InvoiceData,
  deps: SendDeps
): Promise<NotificationResult> {
  const { config } = deps
  const log = deps.log ?? consoleLogger
  const tag = `order ${data.orderNumber} invoice resend`

  try {
    const problem = configProblem(config, log, tag)
    if (problem) return problem
    if (deps.claim && !(await deps.claim())) {
      log.info(`${tag}: already being sent, skipped (duplicate guard)`)
      return { status: 'skipped', reason: 'already sent a moment ago', admin: [], customer: null }
    }
    const client = createWhatsAppClient(config, deps.fetch)
    const customer = await sendCustomer(client, data, config, log, deps.generatePdf ?? ((d) => generateInvoicePdf(d)))
    return { status: overall([customer]), reason: customer.reason, admin: [], customer }
  } catch (error) {
    const reason = safeMessage(error, config.accessToken)
    log.error(`${tag}: unexpected error: ${reason}`)
    return { status: 'failed', reason, admin: [], customer: null }
  }
}
