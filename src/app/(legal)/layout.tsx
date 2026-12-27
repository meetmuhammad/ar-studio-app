import Image from 'next/image'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { BRAND } from '@/lib/brand'
import { LEGAL_LINKS } from './legal-content'

/**
 * Public legal pages (/privacy, /terms, /data-deletion). This route group sits
 * outside (dashboard), so no <Authenticated> guard applies and the pages are
 * prerendered as static HTML. Light and dark follow the app's theme class.
 */
export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex min-h-dvh flex-col bg-background text-foreground"
      style={{
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
    >
      <header className="bg-[#0B0B0B] text-white">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-4 sm:px-6">
          <Link href="/privacy" className="no-underline flex items-center gap-3 text-white" aria-label={`${BRAND.name} legal`}>
            <Image
              src={BRAND.assets.lionMark}
              alt=""
              width={40}
              height={40}
              className="h-10 w-10 rounded-lg"
              priority
            />
            <span className="flex flex-col">
              <span className="brand-font text-base uppercase text-[#D4AF37] sm:text-lg">{BRAND.name}</span>
              <span className="text-xs text-neutral-300">Ahsan Tariq Couture</span>
            </span>
          </Link>
        </div>
        <div className="h-px w-full bg-[#D4AF37]/60" aria-hidden="true" />
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
        <article className="rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm sm:p-8 [&_a]:break-words [&_a]:text-[#8A6A12] dark:[&_a]:text-[#D4AF37]">
          {children}
        </article>
      </main>

      <footer
        className="border-t border-border bg-card"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-6 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <nav aria-label="Legal">
            <ul className="flex flex-wrap gap-x-5 gap-y-2">
              {LEGAL_LINKS.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="text-foreground">
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <p className="text-muted-foreground">
            &copy; 2026 {BRAND.name}
          </p>
        </div>
      </footer>
    </div>
  )
}
