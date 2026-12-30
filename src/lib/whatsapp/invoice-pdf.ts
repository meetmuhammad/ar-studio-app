/**
 * Server-side PDF invoice for a payment, with pdf-lib (pure JS: no headless
 * browser, works in a Vercel Node function; not the edge runtime).
 *
 * The design is the Ahsan Tariq Couture invoice: black A4 page, gold lion
 * logo, Poppins, gold rules, terms and thank-you line. The content is that of
 * the printed receipt (src/components/print-receipt.tsx): order number and
 * date, customer, order schedule, items, comments, payments (advance + every
 * payment), total, total paid, balance due.
 *
 * Fonts and logo are embedded in invoice-assets.ts. The fonts cover Latin-1.
 * Every string goes through pdfText(), which maps what it can (accents, smart
 * quotes, dashes) and replaces the rest (e.g. Urdu script) with '?', so a
 * customer name can never make generation throw or print empty boxes.
 *
 * Content is laid out first (Layout records draw operations per page) and
 * drawn after, so the row height can adapt: the roomiest one that keeps the
 * invoice on a single page wins.
 */
import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, rgb, setCharacterSpacing, type PDFFont, type PDFImage, type PDFPage, type RGB } from 'pdf-lib'
import { BRAND } from '../brand'
import { INVOICE_LOGO_JPEG, POPPINS_LIGHT_TTF, POPPINS_MEDIUM_TTF, POPPINS_REGULAR_TTF } from './invoice-assets'
import { ADVANCE_PAYMENT_ID, formatDate, formatPkr, paymentMethodLabel, type InvoiceData } from './invoice-data'

// Geometry in PDF points, y measured up from the bottom of the page.
const A4: [number, number] = [595.28, 841.89]
const LEFT = 48
const RIGHT = 547.28
const WIDTH = RIGHT - LEFT
/** Left edge of the order schedule and totals blocks. */
const BLOCK_LEFT = 347.28

const BLACK = rgb(0, 0, 0)
const WHITE = rgb(1, 1, 1)
const GOLD = rgb(0.82, 0.663, 0.224)
const ROW_LINE = rgb(0.2, 0.165, 0.07)

const ADDRESS = ['38C Satellite Town', 'Gujranwala, Pakistan', '0321 744 9308']
const THANK_YOU = 'Thank you for choosing Ahsan Tariq'
/** Two lines each at 8 pt; TERMS_TOP leaves room for exactly that. */
const TERMS = [
  'Advance payments are non-refundable and non-transferable, including in the event of cancellation or change of the event.',
  'All prices and details in this invoice are mutually agreed and confirmed. Once issued, the invoice cannot be revised and no further discounts apply.',
]
const EMPTY = '\u2014'

/** Content stays above the footer on every page, and above the terms on the last. */
const FOOTER_TOP = 90
const TERMS_TOP = 164
/** First baseline below the compact header of a continuation page. */
const CONTINUATION_TOP = 726

/** Row heights to try, roomiest first; invoices longer than a page use LONG_ROW_HEIGHT. */
const ROW_HEIGHTS = [34, 30, 26, 23, 20]
const LONG_ROW_HEIGHT = 26
const LINE_HEIGHT = 13
/** A row is never split across pages unless it has more lines than this. */
const MAX_ROW_LINES = 30

const REPLACEMENTS: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '‛': "'",
  '“': '"', '”': '"', '„': '"',
  '–': '-', '—': '-', '−': '-',
  '…': '...', ' ': ' ', '₨': 'Rs', '•': '-',
}

/**
 * Text the embedded fonts can draw: printable ASCII and Latin-1 only, one
 * line (newlines become spaces; callers split lines themselves first).
 */
export function pdfText(value: unknown): string {
  let s = String(value ?? '')
  s = s.replace(/[‘’‚‛“”„–—−… ₨•]/g, (c) => REPLACEMENTS[c] ?? '?')
  s = s.replace(/[\r\n\t\f\v]+/g, ' ')
  let out = ''
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
      out += ch
      continue
    }
    // Strip accents from letters outside Latin-1 (e.g. 'ā' -> 'a').
    const base = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '')
    out += /^[\x20-\x7e]+$/.test(base) ? base : '?'
  }
  return out
}

/** Word-wrap one paragraph (may contain newlines) to a width. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = []
  for (const paragraph of String(text ?? '').split(/\r?\n/)) {
    const words = pdfText(paragraph).split(' ').filter(Boolean)
    if (words.length === 0) {
      lines.push('')
      continue
    }
    let line = ''
    for (let word of words) {
      // A single word longer than the line is broken by characters.
      while (font.widthOfTextAtSize(word, size) > width && word.length > 1) {
        // Longest prefix that fits (binary search; at least one character).
        let lo = 1
        let hi = word.length - 1
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2)
          if (font.widthOfTextAtSize(word.slice(0, mid), size) <= width) lo = mid
          else hi = mid - 1
        }
        const cut = lo
        if (line) {
          lines.push(line)
          line = ''
        }
        lines.push(word.slice(0, cut))
        word = word.slice(cut)
      }
      const next = line ? `${line} ${word}` : word
      if (font.widthOfTextAtSize(next, size) <= width) line = next
      else {
        if (line) lines.push(line)
        line = word
      }
    }
    if (line) lines.push(line)
  }
  return lines
}

interface Fonts {
  light: PDFFont
  regular: PDFFont
  medium: PDFFont
}

interface TextStyle {
  font: PDFFont
  size: number
  color: RGB
  /** Letter spacing in points. */
  tracking?: number
}

interface Column {
  header: string
  x: number
  width: number
  align?: 'right'
}

type Draw = (page: PDFPage) => void

/** Like formatDate, with the month spelled out: '27 December 2026'. */
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
function longDate(value: string | null): string {
  return formatDate(value).replace(/^(\d+) ([A-Z][a-z]{2}) (\d{4})$/, (short, day, month, year) => {
    const name = MONTH_NAMES.find((m) => m.startsWith(month))
    return name ? `${day} ${name} ${year}` : short
  })
}

/** Printed width; tracking counts between letters, not after the last one. */
function textWidth(text: string, style: TextStyle): number {
  return style.font.widthOfTextAtSize(text, style.size) + (style.tracking ?? 0) * Math.max(text.length - 1, 0)
}

function drawText(page: PDFPage, text: string, x: number, y: number, style: TextStyle, align: 'left' | 'right' | 'center' = 'left') {
  const width = align === 'left' ? 0 : textWidth(text, style)
  const left = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x
  if (style.tracking) page.pushOperators(setCharacterSpacing(style.tracking))
  page.drawText(text, { x: left, y, size: style.size, font: style.font, color: style.color })
  if (style.tracking) page.pushOperators(setCharacterSpacing(0))
}

function drawRule(page: PDFPage, y: number, x = LEFT, color = GOLD, thickness = 0.6) {
  page.drawLine({ start: { x, y }, end: { x: RIGHT, y }, thickness, color })
}

/** Flows the invoice content down the pages. `y` is the lowest point used so far. */
class Layout {
  readonly pages: Draw[][] = [[]]
  y = 0

  constructor(readonly fonts: Fonts, readonly rowHeight: number) {}

  /** Tracked gold capitals, the style of every label. */
  label(size: number, tracking: number, color = GOLD): TextStyle {
    return { font: this.fonts.light, size, tracking, color }
  }

  add(draw: Draw) {
    this.pages[this.pages.length - 1].push(draw)
  }

  text(text: string, x: number, y: number, style: TextStyle, align?: 'left' | 'right') {
    this.add((page) => drawText(page, text, x, y, style, align))
  }

  rule(y: number, x?: number, color?: RGB, thickness?: number) {
    this.add((page) => drawRule(page, y, x, color, thickness))
  }

  newPage() {
    this.pages.push([])
    this.y = CONTINUATION_TOP
  }

  /** Break the page unless `height` more points fit above `bottom`. True if it did. */
  ensure(height: number, bottom = FOOTER_TOP): boolean {
    if (this.y - height >= bottom) return false
    this.newPage()
    return true
  }

  /** Lines of plain text; the first baseline is `lead` below the current position. */
  lines(lines: string[], x: number, lead: number, lineHeight: number, style: TextStyle) {
    lines.forEach((line, i) => {
      const step = i === 0 ? lead : lineHeight
      if (this.ensure(step)) this.y += step
      this.y -= step
      this.text(line, x, this.y, style)
    })
  }

  /**
   * Column headers with a gold rule, then rows with thin separators. Headers
   * repeat on every page. `after` is the height that must follow the last row
   * on its page (above the terms), so totals are never stranded.
   */
  table(columns: Column[], rows: string[][], opts: { title?: string; strongRow?: number; after?: number } = {}) {
    const above = (this.rowHeight * 22) / 34
    const below = this.rowHeight - above
    const headerStyle = this.label(7.5, 2)
    const titleHeight = opts.title ? 20 : 0

    // Rows wrapped and, if taller than a page allows, cut into parts.
    const parts = rows.flatMap((row, r) => {
      const strong = r === opts.strongRow
      const style: TextStyle = { font: strong ? this.fonts.medium : this.fonts.regular, size: 9.5, color: WHITE }
      const cells = row.map((cell, i) => wrap(cell, style.font, style.size, columns[i].width))
      const count = Math.max(1, ...cells.map((c) => c.length))
      const result: { cells: string[][]; style: TextStyle; height: number; end: boolean }[] = []
      for (let from = 0; from < count; from += MAX_ROW_LINES) {
        const lines = Math.min(MAX_ROW_LINES, count - from)
        result.push({
          cells: cells.map((c) => c.slice(from, from + lines)),
          style,
          height: this.rowHeight + (lines - 1) * LINE_HEIGHT,
          end: from + lines >= count,
        })
      }
      return result
    })

    const reserve = (i: number) =>
      parts[i].height + (i === parts.length - 1 && opts.after ? opts.after + TERMS_TOP - FOOTER_TOP : 0)
    const header = () => {
      for (const c of columns) {
        const right = c.align === 'right'
        this.text(c.header, right ? c.x + c.width : c.x, this.y, headerStyle, c.align)
      }
      this.y -= 10
      this.rule(this.y)
    }

    // The current position is the baseline of the title or the header.
    this.ensure(titleHeight + 10 + reserve(0))
    if (opts.title) {
      this.text(opts.title, LEFT, this.y, this.label(8, 2.4))
      this.y -= titleHeight
    }
    header()
    parts.forEach((part, i) => {
      if (i > 0 && this.ensure(reserve(i))) header()
      const baseline = this.y - above
      part.cells.forEach((lines, c) => {
        const { x, width, align } = columns[c]
        lines.forEach((line, n) => this.text(line, align === 'right' ? x + width : x, baseline - n * LINE_HEIGHT, part.style, align))
      })
      this.y = baseline - (part.cells.reduce((max, c) => Math.max(max, c.length), 1) - 1) * LINE_HEIGHT - below
      if (part.end) this.rule(this.y, LEFT, ROW_LINE, 0.5)
    })
  }
}

/** Total, paid and balance. An overpayment is spelled out, not shown as a negative balance. */
function totalsOf(data: InvoiceData) {
  const rows: [string, string][] = [
    ['TOTAL ORDER AMOUNT', formatPkr(data.totalAmount)],
    ['TOTAL PAID', formatPkr(data.totalPaid)],
  ]
  if (data.balance < 0) rows.push(['OVERPAID BY', formatPkr(-data.balance)])
  return { rows, balance: formatPkr(Math.max(data.balance, 0)) }
}

function layoutInvoice(data: InvoiceData, fonts: Fonts, rowHeight: number, issued: string): Draw[][] {
  const l = new Layout(fonts, rowHeight)
  const value: TextStyle = { font: fonts.regular, size: 9, color: WHITE }
  const small = l.label(7, 1.5)

  // Title and invoice number / dates
  l.text('INVOICE', LEFT, 625.1, l.label(30, 9))
  const meta: [string, string][] = [
    ['INVOICE NO.', pdfText(data.orderNumber)],
    ['DATE', issued],
    // Orders have no payment due date; the brand's invoices print a dash.
    ['DUE DATE', EMPTY],
  ]
  meta.forEach(([label, text], i) => {
    l.text(label, 397.28, 639.1 - i * 15, small)
    l.text(text, RIGHT, 639.1 - i * 15, value, 'right')
  })

  // Order schedule, right of the customer
  const schedule: [string, string][] = [
    ['ORDER DATE', longDate(data.orderCreatedAt)],
    ['BOOKING DATE', longDate(data.bookingDate)],
    ['DELIVERY DATE', longDate(data.deliveryDate)],
    ['STATUS', data.orderStatus],
  ]
  schedule.forEach(([label, text], i) => {
    l.text(label, BLOCK_LEFT, 563.1 - i * 15, small)
    l.text(pdfText(text), RIGHT, 563.1 - i * 15, value, 'right')
  })

  // Customer
  const customerWidth = BLOCK_LEFT - LEFT - 24
  l.y = 563.1
  l.text('BILLED TO', LEFT, l.y, l.label(7.5, 2))
  l.lines(wrap(data.customer.name, fonts.medium, 12, customerWidth), LEFT, 20, 16, { font: fonts.medium, size: 12, color: WHITE })
  l.lines(data.customer.phone ? wrap(data.customer.phone, fonts.regular, 9, customerWidth) : [EMPTY], LEFT, 16, LINE_HEIGHT, value)
  if (data.customer.address) l.lines(wrap(data.customer.address, fonts.regular, 9, customerWidth), LEFT, 14, LINE_HEIGHT, value)
  // The table starts at a fixed height (a little higher with tight rows)
  // unless the address runs long.
  l.y = l.pages.length === 1 ? Math.min(463.1 + (ROW_HEIGHTS[0] - rowHeight) * 1.5, l.y - 30) : l.y - 36

  const sectionGap = Math.max(22, rowHeight * 0.85)
  if (data.items.length > 0) {
    l.table(
      [
        { header: 'NO.', x: LEFT, width: 28 },
        { header: 'TYPE', x: 88, width: 92 },
        { header: 'DESCRIPTION', x: 192, width: RIGHT - 192 },
      ],
      data.items.map((item, i) => [
        String(i + 1),
        item.type ? item.type.charAt(0).toUpperCase() + item.type.slice(1) : '-',
        item.description || '-',
      ])
    )
    l.y -= sectionGap
  }

  if (data.comments?.trim()) {
    l.ensure(16 + LINE_HEIGHT)
    l.text('ORDER COMMENTS', LEFT, l.y, l.label(7.5, 2))
    l.lines(wrap(data.comments.trim(), fonts.regular, 9, WIDTH), LEFT, 16, LINE_HEIGHT, value)
    l.y -= sectionGap + 4
  }

  // Payments, then totals on the same page as the last payment
  const rows: string[][] = []
  let strongRow: number | undefined
  if (data.advancePaid > 0) {
    const isNew = data.payment.id === ADVANCE_PAYMENT_ID
    if (isNew) strongRow = rows.length
    rows.push([longDate(data.bookingDate), `Advance Payment${isNew ? ' (this payment)' : ''}`, formatPkr(data.advancePaid)])
  }
  for (const p of data.payments) {
    const isNew = p.id === data.payment.id
    if (isNew) strongRow = rows.length
    rows.push([longDate(p.date), `${p.notes || `Payment via ${paymentMethodLabel(p.method)}`}${isNew ? ' (this payment)' : ''}`, formatPkr(p.amount)])
  }
  if (rows.length === 0) rows.push(['-', 'No payments recorded', '-'])

  const totals = totalsOf(data)
  const totalsLead = Math.max(20, (rowHeight * 28) / 34)
  l.table(
    [
      { header: 'DATE', x: LEFT, width: 128 },
      { header: 'DESCRIPTION', x: 192, width: 240 },
      { header: 'AMOUNT', x: 444, width: RIGHT - 444, align: 'right' },
    ],
    rows,
    { title: 'PAYMENTS', strongRow, after: totalsLead + totals.rows.length * 18 - 6 + 26 }
  )

  const totalLabel = l.label(7.5, 1.8, WHITE)
  const totalValue: TextStyle = { font: fonts.regular, size: 9.5, color: WHITE }
  const balanceLabel = l.label(8, 2.2)
  const balanceValue: TextStyle = { font: fonts.medium, size: 15, color: GOLD }
  // Very large amounts push the labels left rather than running into them.
  const left = Math.min(
    BLOCK_LEFT,
    ...totals.rows.map(([label, text]) => RIGHT - textWidth(text, totalValue) - 14 - textWidth(label, totalLabel)),
    RIGHT - textWidth(totals.balance, balanceValue) - 14 - textWidth('BALANCE DUE', balanceLabel)
  )
  l.y -= totalsLead
  totals.rows.forEach(([label, text], i) => {
    l.text(label, left, l.y - i * 18, totalLabel)
    l.text(text, RIGHT, l.y - i * 18, totalValue, 'right')
  })
  l.y -= totals.rows.length * 18 - 6
  l.rule(l.y, left)
  l.y -= 26
  l.text('BALANCE DUE', left, l.y + 1, balanceLabel)
  l.text(totals.balance, RIGHT, l.y, balanceValue, 'right')

  // Terms, at a fixed height above the footer of the last page
  l.text('TERMS & CONDITIONS', LEFT, 146, l.label(7.5, 2))
  TERMS.forEach((term, i) => {
    const y = 128 - i * 28
    l.text(`${i + 1}.`, LEFT, y, { font: fonts.medium, size: 8, color: GOLD })
    wrap(term, fonts.light, 8, RIGHT - 66).forEach((line, n) => l.text(line, 66, y - n * 12, { font: fonts.light, size: 8, color: WHITE }))
  })
  return l.pages
}

/** Background, header and footer of one page. */
function drawFrame(page: PDFPage, index: number, count: number, data: InvoiceData, fonts: Fonts, logo: PDFImage) {
  const small: TextStyle = { font: fonts.light, size: 7, tracking: 1.5, color: GOLD }
  // Bleeds past the page so no viewer shows a light hairline at the edge.
  page.drawRectangle({ x: -2, y: -2, width: A4[0] + 4, height: A4[1] + 4, color: BLACK })
  if (index === 0) {
    page.drawImage(logo, { x: 48.6, y: 705.9, width: 137.8, height: 88 })
    ADDRESS.forEach((line, i) =>
      drawText(page, line.toUpperCase(), RIGHT, 762.5 - i * 14, { ...small, size: 8, tracking: 1.6 }, 'right')
    )
    drawRule(page, 677.1)
  } else {
    page.drawImage(logo, { x: 48.2, y: 766, width: 62.6, height: 40 })
    const number = pdfText(data.orderNumber)
    const style: TextStyle = { font: fonts.regular, size: 9, color: WHITE }
    drawText(page, number, RIGHT, 782, style, 'right')
    drawText(page, 'INVOICE NO.', RIGHT - textWidth(number, style) - 14, 782, small, 'right')
    drawRule(page, 752)
  }
  drawRule(page, 74)
  drawText(page, THANK_YOU.toUpperCase(), A4[0] / 2, 52, { ...small, size: 7.5, tracking: 2.4 }, 'center')
  if (count > 1) drawText(page, `${index + 1} / ${count}`, RIGHT, 52, small, 'right')
}

export async function generateInvoicePdf(data: InvoiceData, opts: { generatedAt?: Date } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const generatedAt = opts.generatedAt ?? new Date()
  doc.setTitle(pdfText(`Invoice ${data.orderNumber}`))
  doc.setAuthor(BRAND.name)
  doc.setCreator(BRAND.name)
  doc.setProducer(BRAND.name)
  doc.setCreationDate(generatedAt)
  doc.setModificationDate(generatedAt)

  // The font files are already subsets (about 15 KB each), so they are embedded whole.
  const fonts: Fonts = {
    light: await doc.embedFont(POPPINS_LIGHT_TTF),
    regular: await doc.embedFont(POPPINS_REGULAR_TTF),
    medium: await doc.embedFont(POPPINS_MEDIUM_TTF),
  }
  const logo = await doc.embedJpg(INVOICE_LOGO_JPEG)

  const issued = longDate(generatedAt.toISOString())
  let pages: Draw[][] | undefined
  for (const rowHeight of ROW_HEIGHTS) {
    const attempt = layoutInvoice(data, fonts, rowHeight, issued)
    if (attempt.length === 1) {
      pages = attempt
      break
    }
  }
  pages ??= layoutInvoice(data, fonts, LONG_ROW_HEIGHT, issued)

  pages.forEach((draws, i) => {
    const page = doc.addPage(A4)
    drawFrame(page, i, pages.length, data, fonts, logo)
    for (const draw of draws) draw(page)
  })

  return doc.save()
}
