/**
 * The facts a payment notification and its PDF invoice are built from, and
 * the formatting shared by both. Pure (no database, no network) so it is
 * unit-tested directly.
 *
 * The figures follow the printed receipt (src/components/print-receipt.tsx):
 *   total paid = orders.advance_paid + sum(payments.amount)
 *   balance    = orders.total_amount - total paid   (negative = overpaid)
 * orders.balance is not used: it is written at order creation and does not
 * follow later payments.
 */

export interface InvoicePayment {
  id: string
  amount: number
  method: string
  /** YYYY-MM-DD */
  date: string
  notes: string | null
}

export interface InvoiceItem {
  type: string
  description: string
}

export interface InvoiceData {
  orderNumber: string
  orderStatus: string
  /** ISO timestamp of the order (orders.created_at). */
  orderCreatedAt: string | null
  bookingDate: string | null
  deliveryDate: string | null
  comments: string | null
  customer: { name: string; phone: string | null; address: string | null }
  items: InvoiceItem[]
  totalAmount: number
  advancePaid: number
  /** Every payment of the order, oldest first, including this one. */
  payments: InvoicePayment[]
  /** What the notification is about: the payment just added, or the advance of a new order. */
  payment: InvoicePayment
  totalPaid: number
  balance: number
}

/** Rows as read from Supabase (see load-payment.ts). */
export interface RawPaymentRow {
  id: string
  amount: number | string
  payment_method: string | null
  payment_date: string
  notes?: string | null
}

export interface RawOrderRow {
  order_number: string
  status: string | null
  created_at?: string | null
  booking_date?: string | null
  delivery_date?: string | null
  comments?: string | null
  total_amount?: number | string | null
  advance_paid?: number | string | null
  payment_method?: string | null
  customers?: { name?: string | null; phone?: string | null; address?: string | null } | null
  order_items?: { order_type?: string | null; description?: string | null; created_at?: string | null }[] | null
}

const num = (value: unknown): number => {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''))
  return Number.isFinite(n) ? n : 0
}

/** Two-decimal money arithmetic without float drift (0.1 + 0.2). */
const money = (n: number) => Math.round(n * 100) / 100

const toPayment = (row: RawPaymentRow): InvoicePayment => ({
  id: row.id,
  amount: num(row.amount),
  method: row.payment_method || 'other',
  date: String(row.payment_date ?? '').slice(0, 10),
  notes: row.notes ?? null,
})

export function buildInvoiceData(order: RawOrderRow, payment: RawPaymentRow, orderPayments: RawPaymentRow[]): InvoiceData {
  const payments = orderPayments.map(toPayment)
  // The payment is always on its own invoice, even if the list was read
  // before it was visible.
  if (!payments.some((p) => p.id === payment.id)) payments.push(toPayment(payment))
  payments.sort((a, b) => a.date.localeCompare(b.date))

  const totalAmount = money(num(order.total_amount))
  const advancePaid = money(num(order.advance_paid))
  const totalPaid = money(advancePaid + payments.reduce((sum, p) => sum + p.amount, 0))

  const items = [...(order.order_items ?? [])]
    .sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))
    .map((i) => ({ type: i.order_type ?? '', description: i.description ?? '' }))

  return {
    orderNumber: order.order_number,
    orderStatus: order.status || 'In Process',
    orderCreatedAt: order.created_at ?? null,
    bookingDate: order.booking_date ?? null,
    deliveryDate: order.delivery_date ?? null,
    comments: order.comments ?? null,
    customer: {
      name: order.customers?.name?.trim() || 'Customer',
      phone: order.customers?.phone ?? null,
      address: order.customers?.address ?? null,
    },
    items,
    totalAmount,
    advancePaid,
    payments,
    payment: toPayment(payment),
    totalPaid,
    balance: money(totalAmount - totalPaid),
  }
}

/** InvoiceData.payment.id when the notification is about the advance, which has no payments row. */
export const ADVANCE_PAYMENT_ID = 'advance'

/**
 * A new order and its advance: the advance is the amount paid, dated on the
 * booking date like its ledger row. `payments` stays empty, so the advance is
 * counted once (from advance_paid).
 */
export function buildAdvanceInvoiceData(order: RawOrderRow): InvoiceData {
  const advance: RawPaymentRow = {
    id: ADVANCE_PAYMENT_ID,
    amount: order.advance_paid ?? 0,
    payment_method: order.payment_method ?? null,
    payment_date: order.booking_date ?? order.created_at ?? '',
  }
  const data = buildInvoiceData({ ...order, advance_paid: 0 }, advance, [advance])
  return { ...data, advancePaid: data.totalPaid, payments: [] }
}

// ---------------------------------------------------------------- formatting

/** 12000 -> 'PKR 12,000'; 12000.5 -> 'PKR 12,000.50'; -500 -> 'PKR -500'. */
export function formatPkr(amount: number): string {
  const rounded = money(amount)
  const whole = Number.isInteger(rounded)
  const text = Math.abs(rounded).toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })
  return `PKR ${rounded < 0 ? '-' : ''}${text}`
}

/** Remaining balance for a message: overpayment is spelled out, not shown as a negative. */
export function formatBalance(balance: number): string {
  if (balance < -0.005) return `PKR 0 (overpaid by ${formatPkr(-balance)})`
  if (balance <= 0.005) return 'PKR 0'
  return formatPkr(balance)
}

const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  bank: 'Bank Transfer',
  card: 'Card',
  online: 'Online',
  other: 'Other',
}

export function paymentMethodLabel(method: string | null | undefined): string {
  if (!method) return 'Other'
  return METHOD_LABELS[method] ?? method.charAt(0).toUpperCase() + method.slice(1)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * 'YYYY-MM-DD' (or an ISO timestamp, read as its Asia/Karachi date) ->
 * '27 Dec 2026'. Date-only strings are not passed through new Date(), which
 * would read them as UTC midnight and could shift the day.
 */
export function formatDate(value: string | null | undefined): string {
  if (!value) return 'Not set'
  let ymd = value
  if (value.length > 10) {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return value
    ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!match) return value
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1] ?? match[2]} ${match[1]}`
}

/**
 * A template parameter: Meta rejects text with newlines, tabs or more than
 * four consecutive spaces, and caps parameter length. Empty values are also
 * rejected, so they become '-'.
 */
export function templateText(value: unknown, maxLength = 200): string {
  const text = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!text) return '-'
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text
}

/** File name for the invoice document: Invoice-<order number>.pdf, safe characters only. */
export function invoiceFilename(orderNumber: string): string {
  const safe = String(orderNumber).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return `Invoice-${safe || 'order'}.pdf`
}
