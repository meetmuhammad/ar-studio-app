/**
 * Phone numbers for WhatsApp: customers.phone is free text, mostly
 * '+92XXXXXXXXXX' but some rows have other lengths, spaces, dashes or no '+'.
 *
 * normalizePhone() returns E.164 ('+923001234567') or null when the number
 * cannot be trusted. A null is skipped and logged, never guessed at: a wrong
 * guess would send someone's invoice to a stranger.
 *
 * Pakistan (+92) mobile numbers:
 *   03XXXXXXXXX     -> +923XXXXXXXXX   (national format, 11 digits)
 *   3XXXXXXXXX      -> +923XXXXXXXXX   (no trunk 0, 10 digits)
 *   923XXXXXXXXX    -> +923XXXXXXXXX   (country code, no '+')
 *   0092XXXXXXXXXX  -> +92XXXXXXXXXX   (international prefix 00)
 *   +92XXXXXXXXXX   -> unchanged
 * A +92 / 92 number must be a mobile: 92 + '3' + 9 digits (12 digits total).
 *
 * Other countries are accepted only when written internationally ('+' or
 * '00' prefix) with 8-15 digits, as E.164 allows. A bare number that is not a
 * Pakistani pattern is ambiguous and rejected.
 */

const PK_MOBILE = /^923\d{9}$/

export function normalizePhone(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  // Only digits, spaces and the usual separators; anything else (letters,
  // 'ext.', two numbers in one field) is not a number we can message.
  if (!/^\+?[\d\s\-().]+$/.test(trimmed)) return null

  const international = trimmed.startsWith('+')
  let digits = trimmed.replace(/\D/g, '')
  let explicitCountry = international

  if (!international && digits.startsWith('00')) {
    digits = digits.slice(2)
    explicitCountry = true
  }

  if (explicitCountry) {
    if (digits.startsWith('92')) return PK_MOBILE.test(digits) ? `+${digits}` : null
    if (digits.startsWith('0')) return null
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null
  }

  if (/^03\d{9}$/.test(digits)) return `+92${digits.slice(1)}`
  if (/^3\d{9}$/.test(digits)) return `+92${digits}`
  if (PK_MOBILE.test(digits)) return `+${digits}`
  return null
}

/** The `to` field of a Cloud API message: the E.164 number without '+'. */
export function toWhatsAppRecipient(e164: string): string {
  return e164.replace(/^\+/, '')
}

/**
 * WHATSAPP_ADMIN_PHONE may list several numbers separated by commas,
 * semicolons or newlines (not spaces: '+92 300 1234567' is one number). Invalid entries are returned separately so they
 * can be logged; duplicates are dropped.
 */
export function parsePhoneList(raw: string | null | undefined): { valid: string[]; invalid: string[] } {
  const valid: string[] = []
  const invalid: string[] = []
  for (const part of (raw ?? '').split(/[,;\n]+/)) {
    const entry = part.trim()
    if (!entry) continue
    const phone = normalizePhone(entry)
    if (!phone) invalid.push(entry)
    else if (!valid.includes(phone)) valid.push(phone)
  }
  return { valid, invalid }
}

/** For logs: keep the country code and last 3 digits only (+92*******567). */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '(none)'
  const digits = phone.replace(/\D/g, '')
  if (digits.length <= 5) return '***'
  return `+${digits.slice(0, 2)}${'*'.repeat(digits.length - 5)}${digits.slice(-3)}`
}
