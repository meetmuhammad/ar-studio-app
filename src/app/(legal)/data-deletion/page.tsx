import type { Metadata } from 'next'
import { BRAND } from '@/lib/brand'
import { ContactDetails, LEGAL_CONTACT, LegalTitle, Section, TextLink } from '../legal-content'

export const metadata: Metadata = {
  title: 'Data Deletion Instructions',
  description: `How to ask ${BRAND.name} to delete your personal data and WhatsApp contact details.`,
}

export default function DataDeletionPage() {
  return (
    <>
      <LegalTitle
        title="User Data Deletion Instructions"
        intro={
          <p>
            You can ask {BRAND.name} to delete your personal data and WhatsApp contact details at any time. This page
            explains how.
          </p>
        }
      />

      <Section title="1. How to request deletion">
        <p>Send us a deletion request in either of these ways:</p>
        <ul>
          <li>
            Email{' '}
            <a href={`mailto:${LEGAL_CONTACT.email}?subject=Data%20deletion%20request`} className="break-all">
              {LEGAL_CONTACT.email}
            </a>
          </li>
          <li>
            Message us on WhatsApp at{' '}
            <a href={LEGAL_CONTACT.whatsappUrl} rel="noopener noreferrer" target="_blank">
              {LEGAL_CONTACT.phoneDisplay}
            </a>
          </li>
        </ul>
        <p>Please include:</p>
        <ul>
          <li>Your full name.</li>
          <li>The phone or WhatsApp number we have on record for you.</li>
          <li>A short note saying you want your data deleted.</li>
        </ul>
        <p>We may ask a simple question to confirm the request comes from you.</p>
      </Section>

      <Section title="2. What gets deleted">
        <ul>
          <li>Your name and contact details, including your phone and WhatsApp number.</li>
          <li>Your measurements and personal notes on your customer record.</li>
          <li>Your WhatsApp contact details used for payment notifications and invoices.</li>
        </ul>
        <p>After deletion we will no longer send you WhatsApp messages.</p>
      </Section>

      <Section title="3. Records we may need to keep">
        <p>
          Some records may be kept only where we are required to keep them for accounting or legal reasons, such as
          payment amounts and dates for completed orders. Where possible these records are kept without your contact
          details, and they are not used to contact you.
        </p>
      </Section>

      <Section title="4. How long it takes">
        <p>
          We process deletion requests within <strong>7 business days</strong>. When it is done, we will send you a
          confirmation by the same channel you used (email or WhatsApp).
        </p>
      </Section>

      <Section title="5. Messages already delivered">
        <p>
          Messages and invoices already delivered to your WhatsApp stay on your phone; you can delete them from your
          chat. Meta processes message delivery data under its own policies. See our{' '}
          <TextLink href="/privacy">Privacy Policy</TextLink> for details.
        </p>
      </Section>

      <Section title="6. Contact us">
        <ContactDetails />
      </Section>
    </>
  )
}
