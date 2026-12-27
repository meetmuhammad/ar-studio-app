import type { Metadata } from 'next'
import { BRAND } from '@/lib/brand'
import { ContactDetails, LegalTitle, Section, TextLink } from '../legal-content'

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description: `How ${BRAND.name} collects, uses and protects customer data, including WhatsApp payment notifications and PDF invoices.`,
}

export default function PrivacyPage() {
  return (
    <>
      <LegalTitle
        title="Privacy Policy"
        intro={
          <p>
            This policy explains what personal information {BRAND.name} collects from its customers, how we use it to
            manage orders and send WhatsApp payment notifications and invoices, and the choices you have.
          </p>
        }
      />

      <Section title="1. Who we are">
        <p>
          {BRAND.name} is a clothing and tailoring studio in Pakistan. Our WhatsApp business account appears as
          &ldquo;Ahsan Tariq Couture&rdquo;. We use an internal order management system to keep customer, order and
          payment records, and to send payment confirmations and invoices to customers on WhatsApp.
        </p>
      </Section>

      <Section title="2. Information we collect">
        <p>We only collect information needed to take, make and deliver your order:</p>
        <ul>
          <li>Your name.</li>
          <li>Your phone number and WhatsApp number.</li>
          <li>Order details, such as the items ordered, design notes, order and delivery dates and order status.</li>
          <li>Body measurements you give us for tailored orders.</li>
          <li>
            Payment details, such as the order total, payment amounts and dates, advance paid, total paid and balance
            due. We do not collect or store card or bank account numbers.
          </li>
        </ul>
      </Section>

      <Section title="3. How we use your information">
        <ul>
          <li>To manage your orders and your customer account with us.</li>
          <li>
            To send you payment confirmations and a PDF invoice on WhatsApp when a payment is recorded against your
            order.
          </li>
          <li>To send internal payment alerts to our studio staff so they know a payment has been received.</li>
          <li>To keep accurate accounting and business records.</li>
        </ul>
        <p>We do not use your information for advertising, and we do not send marketing messages through this service.</p>
      </Section>

      <Section title="4. WhatsApp and Meta">
        <p>
          WhatsApp messages and PDF invoices are delivered through the Meta WhatsApp Cloud API. To deliver a message,
          your WhatsApp number and the message content (including the invoice) are passed to Meta. Meta processes
          message delivery data under its own terms and privacy policy, which you can read at{' '}
          <a href="https://www.whatsapp.com/legal/privacy-policy" rel="noopener noreferrer" target="_blank">
            whatsapp.com/legal
          </a>
          .
        </p>
      </Section>

      <Section title="5. We do not sell your data">
        <p>
          We do not sell, rent or trade your personal information. We share it only with the service providers we need
          to run the service (such as Meta for WhatsApp delivery and our secure database and hosting providers), or
          where the law requires it.
        </p>
      </Section>

      <Section title="6. How long we keep your data">
        <p>
          We keep your information for as long as we need it for your orders and for our accounting records. If you ask
          us to delete it, we will, unless we are required to keep certain records (for example, payment records for
          accounting or legal reasons). See <TextLink href="/data-deletion">Data Deletion Instructions</TextLink>.
        </p>
      </Section>

      <Section title="7. How we protect your data">
        <p>
          Your information is stored in a secure, password-protected system. Only authorised studio staff can sign in,
          and staff only see what they need for their work. Data is sent over encrypted (HTTPS) connections. No system
          is perfectly secure, but we take reasonable steps to keep your information safe.
        </p>
      </Section>

      <Section title="8. Your rights">
        <p>You can ask us to:</p>
        <ul>
          <li>Tell you what information we hold about you.</li>
          <li>Correct information that is wrong or out of date, such as your WhatsApp number.</li>
          <li>Stop sending you WhatsApp notifications.</li>
          <li>
            Delete your personal information (see <TextLink href="/data-deletion">Data Deletion Instructions</TextLink>
            ).
          </li>
        </ul>
        <p>To make a request, contact us using the details below.</p>
      </Section>

      <Section title="9. Changes to this policy">
        <p>
          We may update this policy from time to time. The &ldquo;Last updated&rdquo; date at the top shows when it was
          last changed.
        </p>
      </Section>

      <Section title="10. Contact us">
        <p>For any questions about this policy or your data, contact {BRAND.name}:</p>
        <ContactDetails />
      </Section>
    </>
  )
}
