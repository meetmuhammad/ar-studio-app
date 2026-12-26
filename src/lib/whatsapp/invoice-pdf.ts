/**
 * Server-side PDF invoice for a payment, with pdf-lib (pure JS: no headless
 * browser, works in a Vercel Node function; not the edge runtime).
 *
 * Content mirrors the printed receipt (src/components/print-receipt.tsx):
 * brand, order number and date, customer, order schedule, items, comments,
 * payment details (advance + every payment), total, total paid, balance due.
 *
 * Fonts are the PDF standard Helvetica pair, which only encode WinAnsi
 * (Latin-1 plus a few symbols). Every string goes through pdfText(), which
 * maps what it can (accents, smart quotes, dashes) and replaces the rest
 * (e.g. Urdu script) with '?', so a customer name can never make
 * generation throw. Amounts are written as 'PKR 12,000' (no currency glyph).
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib'
import { BRAND } from '../brand'
import { formatDate, formatPkr, paymentMethodLabel, type InvoiceData } from './invoice-data'

const A4: [number, number] = [595.28, 841.89]
const MARGIN = 42
const GOLD = hex(BRAND.colors.accentLight)
const INK = rgb(0.1, 0.1, 0.1)
const MUTED = rgb(0.4, 0.4, 0.4)
const LINE = rgb(0.75, 0.75, 0.75)
const FILL = rgb(0.96, 0.96, 0.96)

function hex(color: string): RGB {
  const n = parseInt(color.replace('#', ''), 16)
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}

const REPLACEMENTS: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '‛': "'",
  '“': '"', '”': '"', '„': '"',
  '–': '-', '—': '-', '−': '-',
  '…': '...', ' ': ' ', '₨': 'Rs', '•': '-',
}

/**
 * Text the standard fonts can draw: printable ASCII and Latin-1 only, one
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

interface Column {
  header: string
  width: number
  align?: 'left' | 'right'
}

class Writer {
  page!: PDFPage
  y = 0
  readonly width = A4[0] - MARGIN * 2

  constructor(readonly doc: PDFDocument, readonly regular: PDFFont, readonly bold: PDFFont) {
    this.addPage()
  }

  addPage() {
    this.page = this.doc.addPage(A4)
    this.y = A4[1] - MARGIN
  }

  /** Start a new page when fewer than `height` points are left. */
  ensure(height: number) {
    if (this.y - height < MARGIN + 24) this.addPage()
  }

  text(value: string, x: number, opts: { size?: number; font?: PDFFont; color?: RGB; align?: 'left' | 'right'; width?: number } = {}) {
    const size = opts.size ?? 10
    const font = opts.font ?? this.regular
    const t = pdfText(value)
    const drawX = opts.align === 'right' && opts.width ? x + opts.width - font.widthOfTextAtSize(t, size) : x
    this.page.drawText(t, { x: drawX, y: this.y - size, size, font, color: opts.color ?? INK })
  }

  heading(title: string) {
    this.ensure(30)
    this.y -= 8
    this.text(title, MARGIN, { size: 11, font: this.bold, color: GOLD })
    this.y -= 17
  }

  /** Label: value rows in a light box. */
  keyValues(rows: [string, string][]) {
    const size = 9.5
    const labelWidth = 110
    const lines = rows.map(([label, value]) => ({
      label,
      value: wrap(value, this.regular, size, this.width - labelWidth - 16),
    }))
    const height = lines.reduce((h, l) => h + l.value.length * 13, 0) + 10
    // Keep the box on one page unless it is taller than a page.
    this.ensure(Math.min(height, A4[1] - MARGIN * 2 - 40))
    this.page.drawRectangle({ x: MARGIN, y: this.y - height, width: this.width, height, color: FILL })
    this.y -= 5
    for (const l of lines) {
      this.ensure(13)
      this.text(l.label, MARGIN + 8, { size, font: this.bold })
      for (const v of l.value) {
        this.text(v, MARGIN + 8 + labelWidth, { size })
        this.y -= 13
      }
    }
    this.y -= 5
  }

  table(columns: Column[], rows: string[][], opts: { boldRows?: Set<number>; footer?: [string, string][] } = {}) {
    const size = 9
    const pad = 4
    const lineHeight = 11.5
    const drawRow = (cells: string[], font: PDFFont, fill?: RGB) => {
      const wrapped = cells.map((c, i) => wrap(c, font, size, columns[i].width - pad * 2))
      const height = Math.max(...wrapped.map((w) => Math.max(w.length, 1))) * lineHeight + pad * 2
      this.ensure(height)
      const top = this.y
      if (fill) this.page.drawRectangle({ x: MARGIN, y: top - height, width: this.width, height, color: fill })
      let x = MARGIN
      wrapped.forEach((lines, i) => {
        const col = columns[i]
        this.page.drawRectangle({ x, y: top - height, width: col.width, height, borderColor: LINE, borderWidth: 0.6 })
        lines.forEach((line, n) => {
          this.y = top - pad - n * lineHeight
          this.text(line, x + pad, { size, font, align: col.align, width: col.width - pad * 2 })
        })
        x += col.width
      })
      this.y = top - height
    }

    drawRow(columns.map((c) => c.header), this.bold, FILL)
    rows.forEach((row, i) => drawRow(row, opts.boldRows?.has(i) ? this.bold : this.regular))
    for (const [label, value] of opts.footer ?? []) {
      const labelWidth = columns.slice(0, -1).reduce((w, c) => w + c.width, 0)
      const last = columns[columns.length - 1]
      this.ensure(lineHeight + pad * 2)
      const top = this.y
      const height = lineHeight + pad * 2
      this.page.drawRectangle({ x: MARGIN, y: top - height, width: this.width, height, color: FILL, borderColor: LINE, borderWidth: 0.6 })
      this.y = top - pad
      this.text(label, MARGIN + pad, { size, font: this.bold, align: 'right', width: labelWidth - pad * 2 })
      this.text(value, MARGIN + labelWidth + pad, { size, font: this.bold, align: 'right', width: last.width - pad * 2 })
      this.y = top - height
    }
  }
}

export async function generateInvoicePdf(data: InvoiceData, opts: { generatedAt?: Date } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const generatedAt = opts.generatedAt ?? new Date()
  doc.setTitle(pdfText(`Invoice ${data.orderNumber}`))
  doc.setAuthor(BRAND.name)
  doc.setCreator(BRAND.name)
  doc.setProducer(BRAND.name)
  doc.setCreationDate(generatedAt)
  doc.setModificationDate(generatedAt)

  const regular = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const w = new Writer(doc, regular, bold)

  // Letterhead
  w.text(BRAND.name.toUpperCase(), MARGIN, { size: 18, font: bold, color: GOLD })
  w.text('PAYMENT RECEIPT', MARGIN, { size: 12, font: bold, align: 'right', width: w.width })
  w.y -= 22
  w.text(`Order #${data.orderNumber}`, MARGIN, { size: 10, font: bold, align: 'right', width: w.width })
  w.y -= 14
  w.text(`Issued ${formatDate(generatedAt.toISOString())}`, MARGIN, { size: 8.5, color: MUTED, align: 'right', width: w.width })
  w.y -= 12
  w.page.drawLine({ start: { x: MARGIN, y: w.y }, end: { x: MARGIN + w.width, y: w.y }, thickness: 1.5, color: GOLD })
  w.y -= 8

  w.heading('Customer Information')
  const customerRows: [string, string][] = [['Name', data.customer.name], ['Phone', data.customer.phone || '-']]
  if (data.customer.address) customerRows.push(['Address', data.customer.address])
  w.keyValues(customerRows)

  w.heading('Order Schedule')
  w.keyValues([
    ['Order date', formatDate(data.orderCreatedAt)],
    ['Booking date', formatDate(data.bookingDate)],
    ['Delivery date', formatDate(data.deliveryDate)],
    ['Status', data.orderStatus],
  ])

  if (data.items.length > 0) {
    w.heading('Order Items')
    w.table(
      [
        { header: '#', width: 30 },
        { header: 'Type', width: 90 },
        { header: 'Description', width: w.width - 120 },
      ],
      data.items.map((item, i) => [String(i + 1), item.type ? item.type.charAt(0).toUpperCase() + item.type.slice(1) : '-', item.description || '-'])
    )
  }

  if (data.comments) {
    w.heading('Order Comments')
    w.keyValues([['Comments', data.comments]])
  }

  w.heading('Payment Details')
  const rows: string[][] = []
  const boldRows = new Set<number>()
  if (data.advancePaid > 0) rows.push([formatDate(data.bookingDate), 'Advance Payment', formatPkr(data.advancePaid)])
  for (const p of data.payments) {
    const description = `${p.notes || `Payment via ${paymentMethodLabel(p.method)}`}${p.id === data.payment.id ? ' (this payment)' : ''}`
    if (p.id === data.payment.id) boldRows.add(rows.length)
    rows.push([formatDate(p.date), description, formatPkr(p.amount)])
  }
  if (rows.length === 0) rows.push(['-', 'No payments recorded', '-'])
  w.table(
    [
      { header: 'Date', width: 90 },
      { header: 'Description', width: w.width - 200 },
      { header: 'Amount', width: 110, align: 'right' },
    ],
    rows,
    {
      boldRows,
      footer: [
        ['Total Order Amount', formatPkr(data.totalAmount)],
        ['Total Paid', formatPkr(data.totalPaid)],
        ['Balance Due', formatPkr(data.balance)],
      ],
    }
  )

  w.ensure(40)
  w.y -= 22
  w.text(`Thank you for choosing ${BRAND.name}.`, MARGIN, { size: 10, font: bold })
  w.y -= 14
  w.text('This receipt was generated automatically when your payment was recorded.', MARGIN, { size: 8, color: MUTED })

  // Page numbers
  const pages = doc.getPages()
  pages.forEach((page, i) => {
    const label = `${pdfText(BRAND.name)}  |  Order #${pdfText(data.orderNumber)}  |  Page ${i + 1} of ${pages.length}`
    page.drawText(label, { x: MARGIN, y: MARGIN - 18, size: 7.5, font: regular, color: MUTED })
  })

  return doc.save()
}
