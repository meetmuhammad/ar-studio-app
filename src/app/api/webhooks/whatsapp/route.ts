import { NextRequest, NextResponse } from 'next/server'
import crypto from 'node:crypto'

// HMAC verification uses node:crypto, so this must not run on the edge.
export const runtime = 'nodejs'
// The GET handshake depends on query params and must never be cached.
export const dynamic = 'force-dynamic'

/**
 * Public Meta WhatsApp Cloud API webhook (no auth guard: Meta calls it).
 *
 * GET  - verification handshake (hub.mode / hub.verify_token / hub.challenge),
 *        checked against WHATSAPP_WEBHOOK_VERIFY_TOKEN.
 * POST - delivery statuses and inbound messages. If WHATSAPP_APP_SECRET is
 *        set, x-hub-signature-256 is verified (401 on mismatch); otherwise
 *        verification is skipped. Everything else answers 200 so Meta does
 *        not retry. Only metadata is logged, never message content.
 */

const TAG = '[whatsapp-webhook]'

/** Constant-time string compare; hashing first makes lengths equal. */
function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest()
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest()
  return crypto.timingSafeEqual(ha, hb)
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  return undefined
}

function mask(v: unknown): string {
  const s = str(v)
  if (!s) return '(none)'
  return s.length <= 4 ? '****' : `****${s.slice(-4)}`
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const mode = params.get('hub.mode')
  const token = params.get('hub.verify_token')
  const challenge = params.get('hub.challenge')
  const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN

  if (mode === 'subscribe' && expected && token !== null && safeEqual(token, expected)) {
    return new NextResponse(challenge ?? '', {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    })
  }

  return new NextResponse('Forbidden', {
    status: 403,
    headers: { 'Content-Type': 'text/plain' },
  })
}

function logStatus(status: Record<string, unknown>) {
  const parts = [
    TAG,
    'status',
    `wamid=${str(status.id) ?? '(none)'}`,
    `status=${str(status.status) ?? '(none)'}`,
    `recipient=${mask(status.recipient_id)}`,
    `timestamp=${str(status.timestamp) ?? '(none)'}`,
  ]

  if (isRecord(status.conversation) && str(status.conversation.id)) {
    parts.push(`conversation=${str(status.conversation.id)}`)
  }

  if (isRecord(status.pricing)) {
    const p = status.pricing
    parts.push(
      `pricing=${JSON.stringify({
        category: p.category,
        billable: p.billable,
        pricing_model: p.pricing_model,
        type: p.type,
      })}`
    )
  }

  const errors = asArray(status.errors).filter(isRecord)
  if (errors.length > 0) {
    const details = errors.map((e) => ({
      code: e.code,
      title: e.title,
      message: e.message,
      details: isRecord(e.error_data) ? e.error_data.details : undefined,
      href: e.href,
    }))
    parts.push(`errors=${JSON.stringify(details)}`)
  }

  const line = parts.join(' ')
  if (status.status === 'failed' || errors.length > 0) console.error(line)
  else console.log(line)
}

function logMessages(messages: unknown[]) {
  const items = messages.filter(isRecord)
  if (items.length === 0) return
  const types = Array.from(new Set(items.map((m) => str(m.type) ?? 'unknown')))
  const senders = Array.from(new Set(items.map((m) => mask(m.from))))
  console.log(
    `${TAG} inbound messages count=${items.length} types=${types.join(',')} from=${senders.join(',')}`
  )
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text()

    const secret = process.env.WHATSAPP_APP_SECRET
    if (secret) {
      const header = request.headers.get('x-hub-signature-256')
      const expected =
        'sha256=' + crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex')
      if (!header || !safeEqual(header, expected)) {
        console.warn(`${TAG} signature verification failed (${header ? 'mismatch' : 'missing header'})`)
        return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
      }
    }

    let payload: unknown
    try {
      payload = JSON.parse(raw)
    } catch {
      console.warn(`${TAG} invalid JSON body ignored`)
      return NextResponse.json({ received: true }, { status: 200 })
    }

    if (isRecord(payload)) {
      for (const entry of asArray(payload.entry)) {
        if (!isRecord(entry)) continue
        for (const change of asArray(entry.changes)) {
          if (!isRecord(change) || !isRecord(change.value)) continue
          const value = change.value
          for (const status of asArray(value.statuses)) {
            if (isRecord(status)) logStatus(status)
          }
          logMessages(asArray(value.messages))
        }
      }
    }
  } catch (err) {
    console.error(`${TAG} failed to process webhook:`, err instanceof Error ? err.message : err)
  }

  return NextResponse.json({ received: true }, { status: 200 })
}
