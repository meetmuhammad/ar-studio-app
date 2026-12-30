/**
 * WhatsApp Cloud API configuration, read from environment variables only.
 * Setup and the meaning of every variable: docs/WHATSAPP_SETUP.md.
 *
 * Nothing is sent unless WHATSAPP_ENABLED is exactly 'true' AND the access
 * token and phone number id are set. Each recipient side (admin, customer)
 * additionally needs its own template name (and the admin side a number);
 * a side that is not configured is skipped with a log line.
 */

export type NotifyMode = 'every_payment' | 'fully_paid'

export interface WhatsAppConfig {
  enabled: boolean
  accessToken: string
  phoneNumberId: string
  apiVersion: string
  /** Raw WHATSAPP_ADMIN_PHONE (comma-separated list allowed). */
  adminPhones: string
  adminTemplateName: string
  customerTemplateName: string
  templateLang: string
  notifyMode: NotifyMode
  /** Timeout for each request to Meta, in milliseconds. */
  timeoutMs: number
}

export const DEFAULT_API_VERSION = 'v21.0'
export const DEFAULT_TEMPLATE_LANG = 'en'
export const DEFAULT_TIMEOUT_MS = 10_000

type Env = Record<string, string | undefined>

const str = (value: string | undefined) => (value ?? '').trim()

export function parseNotifyMode(raw: string | undefined): NotifyMode {
  return str(raw).toLowerCase() === 'fully_paid' ? 'fully_paid' : 'every_payment'
}

export function readWhatsAppConfig(env: Env = process.env): WhatsAppConfig {
  return {
    enabled: str(env.WHATSAPP_ENABLED) === 'true',
    accessToken: str(env.WHATSAPP_ACCESS_TOKEN),
    phoneNumberId: str(env.WHATSAPP_PHONE_NUMBER_ID),
    apiVersion: str(env.WHATSAPP_API_VERSION) || DEFAULT_API_VERSION,
    adminPhones: str(env.WHATSAPP_ADMIN_PHONE),
    adminTemplateName: str(env.WHATSAPP_ADMIN_TEMPLATE_NAME),
    customerTemplateName: str(env.WHATSAPP_CUSTOMER_TEMPLATE_NAME),
    templateLang: str(env.WHATSAPP_TEMPLATE_LANG) || DEFAULT_TEMPLATE_LANG,
    notifyMode: parseNotifyMode(env.WHATSAPP_NOTIFY_MODE),
    timeoutMs: DEFAULT_TIMEOUT_MS,
  }
}

/** Names of the variables without which nothing at all can be sent. */
export function missingCoreConfig(config: WhatsAppConfig): string[] {
  const missing: string[] = []
  if (!config.accessToken) missing.push('WHATSAPP_ACCESS_TOKEN')
  if (!config.phoneNumberId) missing.push('WHATSAPP_PHONE_NUMBER_ID')
  return missing
}

/**
 * WHATSAPP_NOTIFY_MODE filter, applied to both admin and customer messages:
 *   every_payment (default) -> every new payment, and every new order's advance
 *   fully_paid              -> only when the remaining balance after this
 *                              payment (or advance) is <= 0
 */
export function shouldNotify(mode: NotifyMode, remainingBalance: number): boolean {
  if (mode === 'fully_paid') return remainingBalance <= 0.005
  return true
}
