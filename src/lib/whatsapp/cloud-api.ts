/**
 * Minimal Meta WhatsApp Business Cloud API client: upload a media file and
 * send a template message. https://developers.facebook.com/docs/whatsapp/cloud-api
 *
 *   POST https://graph.facebook.com/{version}/{phone_number_id}/media
 *   POST https://graph.facebook.com/{version}/{phone_number_id}/messages
 *
 * Every request has a timeout. Errors are thrown as WhatsAppApiError with
 * Meta's error code/message; the access token never appears in an error or a
 * log line. `fetch` is injectable so tests never reach the network.
 *
 * TEMPLATE PARAMETER ORDER: must match docs/WHATSAPP_SETUP.md exactly.
 *   Admin template body:    {{1}} order number, {{2}} customer name,
 *                           {{3}} amount, {{4}} method, {{5}} payment date,
 *                           {{6}} remaining balance, {{7}} order status
 *   Customer template:      header DOCUMENT (the PDF invoice);
 *                           body {{1}} customer name, {{2}} order number,
 *                           {{3}} amount paid, {{4}} remaining balance
 */
import type { WhatsAppConfig } from './config'
import { templateText } from './invoice-data'

export const GRAPH_BASE_URL = 'https://graph.facebook.com'

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    readonly details: { status?: number; code?: number; subcode?: number; fbtraceId?: string; timeout?: boolean } = {}
  ) {
    super(message)
    this.name = 'WhatsAppApiError'
  }
}

export interface AdminTemplateParams {
  orderNumber: string
  customerName: string
  amount: string
  method: string
  paymentDate: string
  remainingBalance: string
  orderStatus: string
}

export interface CustomerTemplateParams {
  customerName: string
  orderNumber: string
  amountPaid: string
  remainingBalance: string
}

type TextParameter = { type: 'text'; text: string }

export interface TemplateMessage {
  messaging_product: 'whatsapp'
  recipient_type: 'individual'
  to: string
  type: 'template'
  template: {
    name: string
    language: { code: string }
    components: (
      | { type: 'header'; parameters: { type: 'document'; document: { id: string; filename: string } }[] }
      | { type: 'body'; parameters: TextParameter[] }
    )[]
  }
}

const text = (value: string): TextParameter => ({ type: 'text', text: templateText(value) })

/** Admin template body parameters, in {{1}}..{{7}} order. */
export function adminBodyParameters(p: AdminTemplateParams): TextParameter[] {
  return [p.orderNumber, p.customerName, p.amount, p.method, p.paymentDate, p.remainingBalance, p.orderStatus].map(text)
}

/** Customer template body parameters, in {{1}}..{{4}} order. */
export function customerBodyParameters(p: CustomerTemplateParams): TextParameter[] {
  return [p.customerName, p.orderNumber, p.amountPaid, p.remainingBalance].map(text)
}

export function buildAdminTemplateMessage(
  to: string,
  templateName: string,
  lang: string,
  params: AdminTemplateParams
): TemplateMessage {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: templateName,
      language: { code: lang },
      components: [{ type: 'body', parameters: adminBodyParameters(params) }],
    },
  }
}

export function buildCustomerTemplateMessage(
  to: string,
  templateName: string,
  lang: string,
  document: { mediaId: string; filename: string },
  params: CustomerTemplateParams
): TemplateMessage {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: templateName,
      language: { code: lang },
      components: [
        { type: 'header', parameters: [{ type: 'document', document: { id: document.mediaId, filename: document.filename } }] },
        { type: 'body', parameters: customerBodyParameters(params) },
      ],
    },
  }
}

type ClientConfig = Pick<WhatsAppConfig, 'accessToken' | 'phoneNumberId' | 'apiVersion' | 'timeoutMs'>

export interface WhatsAppClient {
  uploadMedia(file: Uint8Array, filename: string, mimeType: string): Promise<string>
  sendMessage(message: TemplateMessage): Promise<{ messageId: string | null }>
}

export function createWhatsAppClient(config: ClientConfig, fetchImpl: FetchLike = fetch): WhatsAppClient {
  const base = `${GRAPH_BASE_URL}/${encodeURIComponent(config.apiVersion)}/${encodeURIComponent(config.phoneNumberId)}`

  async function call(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${config.accessToken}`)

    let response: Response
    try {
      response = await fetchImpl(`${base}/${path}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(config.timeoutMs),
      })
    } catch (error) {
      const name = (error as { name?: string })?.name
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new WhatsAppApiError(`WhatsApp ${path}: timed out after ${config.timeoutMs} ms`, { timeout: true })
      }
      throw new WhatsAppApiError(`WhatsApp ${path}: network error: ${(error as Error)?.message ?? String(error)}`)
    }

    let body: Record<string, unknown> = {}
    try {
      body = (await response.json()) as Record<string, unknown>
    } catch {
      // Non-JSON body (proxy error page); the status says enough.
    }

    if (!response.ok) {
      const err = (body.error ?? {}) as { message?: string; code?: number; error_subcode?: number; fbtrace_id?: string }
      throw new WhatsAppApiError(
        `WhatsApp ${path}: HTTP ${response.status}${err.code ? ` code ${err.code}` : ''}: ${err.message ?? 'request failed'}`,
        { status: response.status, code: err.code, subcode: err.error_subcode, fbtraceId: err.fbtrace_id }
      )
    }
    return body
  }

  return {
    async uploadMedia(file, filename, mimeType) {
      const form = new FormData()
      form.append('messaging_product', 'whatsapp')
      form.append('type', mimeType)
      // Copy into a fresh ArrayBuffer: Blob needs a plain (not shared) buffer.
      const bytes = new Uint8Array(file.byteLength)
      bytes.set(file)
      form.append('file', new Blob([bytes.buffer], { type: mimeType }), filename)
      const body = await call('media', { method: 'POST', body: form })
      if (typeof body.id !== 'string' || !body.id) throw new WhatsAppApiError('WhatsApp media: response has no media id')
      return body.id
    },

    async sendMessage(message) {
      const body = await call('messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message),
      })
      const messages = body.messages as { id?: string }[] | undefined
      return { messageId: messages?.[0]?.id ?? null }
    },
  }
}
