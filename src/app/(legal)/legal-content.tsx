import Link from 'next/link'
import type { ReactNode } from 'react'

/** Contact details shown on every legal page. */
export const LEGAL_CONTACT = {
  email: 'ahsantariq1991@gmail.com',
  phoneDisplay: '+92 321 7449308',
  phoneTel: '+923217449308',
  whatsappUrl: 'https://wa.me/923217449308',
} as const

export const LAST_UPDATED = '28 December 2026'

export const LEGAL_LINKS = [
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms of Service' },
  { href: '/data-deletion', label: 'Data Deletion' },
] as const

/** Page title block: the document name and its last-updated date. */
export function LegalTitle({ title, intro }: { title: string; intro?: ReactNode }) {
  return (
    <header className="mb-8 border-b border-border pb-6">
      <h1 className="text-3xl leading-tight text-foreground sm:text-4xl">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">Last updated: {LAST_UPDATED}</p>
      {intro && <div className="mt-4 text-base leading-7 text-foreground">{intro}</div>}
    </header>
  )
}

/** A numbered section with a heading. */
export function Section({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="mt-8 first:mt-0">
      <h2 className="mb-3 text-xl leading-snug text-foreground">{title}</h2>
      <div className="space-y-3 text-base leading-7 text-foreground [&_li]:pl-1 [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:space-y-1.5 [&_ol]:pl-6">
        {children}
      </div>
    </section>
  )
}

/** Email and WhatsApp/phone contact, as links. */
export function ContactDetails() {
  return (
    <ul>
      <li>
        Email:{' '}
        <a href={`mailto:${LEGAL_CONTACT.email}`} className="break-all">
          {LEGAL_CONTACT.email}
        </a>
      </li>
      <li>
        WhatsApp:{' '}
        <a href={LEGAL_CONTACT.whatsappUrl} rel="noopener noreferrer" target="_blank">
          {LEGAL_CONTACT.phoneDisplay}
        </a>
      </li>
      <li>
        Phone: <a href={`tel:${LEGAL_CONTACT.phoneTel}`}>{LEGAL_CONTACT.phoneDisplay}</a>
      </li>
    </ul>
  )
}

/** Internal link styled like body links. */
export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href}>{children}</Link>
}
