import type { Metadata } from 'next'
import { BRAND } from '@/lib/brand'
import { ContactDetails, LegalTitle, Section, TextLink } from '../legal-content'

export const metadata: Metadata = {
  title: 'Terms of Service',
  description: `Terms of Service for ${BRAND.name}'s order management and WhatsApp notification service.`,
}

export default function TermsPage() {
  return (
    <>
      <LegalTitle
        title="Terms of Service"
        intro={
          <p>
            These terms apply to {BRAND.name}&rsquo;s order management and WhatsApp notification service. Please read
            them together with our <TextLink href="/privacy">Privacy Policy</TextLink>.
          </p>
        }
      />

      <Section title="1. Acceptance">
        <p>
          By placing an order with {BRAND.name} and giving us your WhatsApp number, you agree to these terms and to
          receive order and payment messages from us on WhatsApp.
        </p>
      </Section>

      <Section title="2. The service">
        <p>We use an internal system to:</p>
        <ul>
          <li>Keep records of your orders and payments.</li>
          <li>Send you payment confirmations on WhatsApp when a payment is recorded.</li>
          <li>Send you a PDF invoice for your order on WhatsApp.</li>
        </ul>
        <p>
          Messages are sent from our WhatsApp business account, &ldquo;Ahsan Tariq Couture&rdquo;. The service is
          provided free of charge to our customers.
        </p>
      </Section>

      <Section title="3. Your responsibilities">
        <ul>
          <li>Give us a correct WhatsApp number that belongs to you, and tell us if it changes.</li>
          <li>Check the payment details in our messages and invoices, and tell us promptly if anything is wrong.</li>
          <li>Do not share invoices in a way that could be misleading or fraudulent.</li>
        </ul>
        <p>We are not responsible for messages sent to a wrong number that was given to us.</p>
      </Section>

      <Section title="4. Message content">
        <p>
          Our messages are transactional only: payment confirmations, payment amounts and balances, order references and
          invoices. We do not send advertising through this service. If you no longer want WhatsApp notifications, tell
          us and we will stop sending them.
        </p>
      </Section>

      <Section title="5. WhatsApp availability">
        <p>
          Messages are delivered through the Meta WhatsApp Cloud API. Delivery depends on Meta&rsquo;s services, your
          phone and your network connection, so we cannot guarantee that every message arrives or arrives on time. If you
          do not receive a confirmation or invoice, contact us and we will send it again or give it to you another way.
        </p>
      </Section>

      <Section title="6. Orders and payments">
        <p>
          Your orders, prices, advance payments, delivery dates, alterations and refunds are governed by the
          studio&rsquo;s own order terms agreed with you when you place the order. WhatsApp messages and invoices are a
          record of those orders and payments; they do not change those terms. If a message and our records differ, our
          studio records will be corrected and the correct figures apply.
        </p>
      </Section>

      <Section title="7. Limitation of liability">
        <p>
          We take care to keep our records and messages accurate. To the extent the law allows, {BRAND.name} is not
          liable for losses caused by messages that are delayed or not delivered, by a wrong number given to us, or by
          problems with WhatsApp, Meta or your network. Nothing in these terms limits any rights you have under the law
          of Pakistan that cannot be limited.
        </p>
      </Section>

      <Section title="8. Changes to these terms">
        <p>
          We may update these terms from time to time. The &ldquo;Last updated&rdquo; date at the top shows when they
          were last changed. If you keep using the service after a change, the updated terms apply.
        </p>
      </Section>

      <Section title="9. Governing law">
        <p>These terms are governed by the laws of Pakistan.</p>
      </Section>

      <Section title="10. Contact us">
        <p>For any questions about these terms, contact {BRAND.name}:</p>
        <ContactDetails />
      </Section>
    </>
  )
}
