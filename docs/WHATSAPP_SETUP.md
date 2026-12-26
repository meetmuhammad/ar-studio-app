# WhatsApp payment notifications (Meta Cloud API)

When a payment is **added** to an order, the server sends:

1. **Admin**: a Utility template message to every number in `WHATSAPP_ADMIN_PHONE`.
2. **Customer**: a Utility template message with the **PDF invoice** as a document header, to the order's customer phone.

Nothing is sent unless `WHATSAPP_ENABLED=true`. Editing a payment does not send anything. Neither does the order advance (`orders.advance_paid`, set when the order is created), because it is not a payment row.

Code: `src/lib/whatsapp/` (the parameter order is documented in `cloud-api.ts`), endpoint `src/app/api/notifications/payment-whatsapp/route.ts`, tests `src/lib/whatsapp/whatsapp.test.ts`.

---

## 1. Meta setup (one time)

1. **Meta Business account**: create or verify one at <https://business.facebook.com>. Business verification raises your messaging limits, and you need it for production volume.
2. **App**: go to <https://developers.facebook.com> → *My Apps* → *Create app* → type **Business** → add the **WhatsApp** product, linked to that business account.
3. **Dedicated phone number**: in *WhatsApp → API Setup* (or WhatsApp Manager → *Phone numbers*), add a number that is **not** registered on the WhatsApp or WhatsApp Business app. Verify it by SMS or a call, and set the display name (it is reviewed). Meta's test number only messages up to 5 numbers you allow-list, so use it only for trying things out.
4. **Phone number ID**: copy the **Phone number ID** (not the phone number, and not the WABA ID) from *WhatsApp → API Setup*. This is `WHATSAPP_PHONE_NUMBER_ID`.
5. **Permanent access token (system user)**. The token on the API Setup page expires after 24 hours, so do not use it.
   - Business Settings → *Users → System users* → **Add** → role **Admin**.
   - *Assign assets* → your app (full control) and your WhatsApp account (full control).
   - **Generate new token** → pick the app → expiry **Never** → permissions `whatsapp_business_messaging` and `whatsapp_business_management`.
   - Copy the token once. This is `WHATSAPP_ACCESS_TOKEN`. Store it only in Vercel, never in the repo.
6. **Payment method** on the WhatsApp account (WhatsApp Manager → *Payment settings*). Business-initiated Utility templates are billed per message.
7. **Create the two templates** in section 3 and wait until both show **Active / Approved**.

## 2. Environment variables (Vercel → Project → Settings → Environment Variables)

Add these for **Production** (and Preview if you want previews to send real messages; usually you don't).

| Variable | Example | Notes |
|---|---|---|
| `WHATSAPP_ENABLED` | `true` | Only the exact value `true` sends. Any other value, or unset, means nothing is sent and one log line is written. |
| `WHATSAPP_ACCESS_TOKEN` | `EAAG...` | Permanent system-user token. **Secret.** Never logged. |
| `WHATSAPP_PHONE_NUMBER_ID` | `123456789012345` | Phone number ID from API Setup. |
| `WHATSAPP_ADMIN_PHONE` | `+923001234567,+923211234567` | One or more admin numbers, separated by commas. Formats as for customers (see below). |
| `WHATSAPP_API_VERSION` | `v21.0` | Optional, default `v21.0`. |
| `WHATSAPP_ADMIN_TEMPLATE_NAME` | `payment_received_admin` | Must match the approved template name exactly. |
| `WHATSAPP_CUSTOMER_TEMPLATE_NAME` | `payment_invoice_customer` | Must match the approved template name exactly. |
| `WHATSAPP_TEMPLATE_LANG` | `en` | Optional, default `en`. Must be the language the templates were approved in (`en`, not `en_US`, unless you created them as English (US)). |
| `WHATSAPP_NOTIFY_MODE` | `every_payment` | Optional. See below. |

Redeploy after you change variables.

If the token or phone number ID is missing, nothing is sent (`not_configured`). If only the admin number or admin template is missing, the admin message is skipped and the customer invoice still goes out, and the other way round.

### `WHATSAPP_NOTIFY_MODE`

- `every_payment` (default): notify on every new payment.
- `fully_paid`: notify only when the remaining balance **after this payment** is ≤ 0 (order fully paid or overpaid). This applies to **both** the admin message and the customer invoice.

Remaining balance = `total_amount − (advance_paid + sum of all payments)`, the same figure as on the printed receipt.

### Phone numbers

Customer numbers come from `customers.phone` and are converted to E.164:
`03XXXXXXXXX`, `3XXXXXXXXX`, `923XXXXXXXXX`, `0092 3XX…` and `+92 3XX…` all become `+923XXXXXXXXX`. Spaces, dashes and brackets are ignored. A Pakistani number must be a mobile number (`+92 3` followed by 9 digits). A foreign number must be written with `+` or `00`. Anything else is **skipped and logged**, never guessed. The admin message still goes out.

## 3. Templates to submit (WhatsApp Manager → *Message templates* → *Create template*)

Create both with category **Utility** and language **English (`en`)**. Copy the text exactly. The `{{n}}` numbers and their order are fixed by the code.

### Template 1: admin

- **Name:** `payment_received_admin`
- **Category:** Utility
- **Language:** English (`en`)
- **Header:** none
- **Body:**

```
A new payment has been recorded at Ahsan Tariq Studio.

Order: {{1}}
Customer: {{2}}
Amount paid: {{3}}
Payment method: {{4}}
Payment date: {{5}}
Remaining balance: {{6}}
Order status: {{7}}

This is an automated notification from the studio app.
```

- **Footer:** none. **Buttons:** none.
- **Body parameters (code order):**

| # | Value | Example (enter as the sample in Meta) |
|---|---|---|
| {{1}} | Order number | `ATC-0042` |
| {{2}} | Customer name | `Ayesha Khan` |
| {{3}} | Payment amount | `PKR 12,000` |
| {{4}} | Payment method | `Bank Transfer` |
| {{5}} | Payment date | `27 Dec 2026` |
| {{6}} | Remaining balance after this payment | `PKR 23,000` |
| {{7}} | Order status | `In Process` |

### Template 2: customer invoice

- **Name:** `payment_invoice_customer`
- **Category:** Utility
- **Language:** English (`en`)
- **Header:** **Media → Document**. Upload any sample PDF when Meta asks. Each message sends the real invoice, `Invoice-<order number>.pdf`.
- **Body:**

```
Dear {{1}}, thank you for your payment for order {{2}} at Ahsan Tariq Studio.

Amount paid: {{3}}
Remaining balance: {{4}}

Your invoice is attached as a PDF. Please contact us if you have any questions.
```

- **Footer:** none. **Buttons:** none.
- **Body parameters (code order):**

| # | Value | Example |
|---|---|---|
| {{1}} | Customer name | `Ayesha Khan` |
| {{2}} | Order number | `ATC-0042` |
| {{3}} | Amount paid (this payment) | `PKR 12,000` |
| {{4}} | Remaining balance after this payment | `PKR 23,000` |

Amounts are written as `PKR 12,000`, or `PKR 12,000.50` when the amount has paise. An overpaid order shows the balance as `PKR 0 (overpaid by PKR 500)`.

If you rename a template, update the matching `*_TEMPLATE_NAME` variable. If you change the body, keep the same number of `{{n}}` with the same meaning. Otherwise Meta rejects the message (error 132000 / 132001) and it is only logged.

## 4. How it is triggered

- **Web app**: the payment modal records the payment, which is unchanged. Only after it succeeds does the modal call `POST /api/notifications/payment-whatsapp { paymentId }` in the background (fire-and-forget). The save never waits for the call, and a WhatsApp failure shows no error and never rolls the payment back. Edits do not call it.
- **Mobile / API**: `POST /api/payments` notifies after it has sent its response (`after()` from `next/server`). The response is unchanged.
- The endpoint is **admin only**: 401 without a valid token, 403 for staff, 404 for a payment outside the caller's businesses. Amounts, names and phones are loaded on the server from the payment id. Nothing from the client is trusted.
- **Duplicates**: each payment has exactly one trigger path (web → endpoint, mobile → `/api/payments`). On top of that, only payments created in the last 15 minutes are notified, which blocks replays of old payments, and each server instance remembers which payment ids it has already sent. That memory is not shared between serverless instances, so a client that deliberately calls the endpoint twice at the same moment could send twice. If you ever need exactly-once delivery, add a table such as `whatsapp_notifications(payment_id uuid primary key, status text, sent_at timestamptz, error text)` and claim the row with `insert … on conflict do nothing` before sending. This change does not include that table.
- **Resilience**: every call to Meta has a 10 s timeout. Meta errors, network errors, timeouts, invalid numbers and PDF errors are caught and logged with a `[whatsapp]` prefix: masked phone numbers, never the token.

## 5. Testing it

1. Set the variables on a Preview deployment, with your own number in `WHATSAPP_ADMIN_PHONE` and a test customer that has your number.
2. Add a small payment to that customer's order.
3. Check Vercel → *Logs* for `[whatsapp]` lines, e.g. `admin message sent to +92*******567 (wamid…)`.
4. Common Meta errors: `190` bad or expired token; `131030` recipient not in the test number's allow-list; `132001` template name or language wrong; `132000` wrong number of parameters; `131047` only applies to free-form messages, so templates are not affected.

Unit tests (no network): `node --import tsx --test src/lib/whatsapp/whatsapp.test.ts`
