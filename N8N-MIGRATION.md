# n8n → Netlify functions migration

All 16 n8n workflows now run inside this repo's Netlify functions. The mobile app
(YellowFeatherBooksApp) never called n8n directly — it only calls these functions —
so it needs **no code change or new build**.

## What replaced what

| n8n workflow | Now handled by |
|---|---|
| OTP Email | `send-otp`, `staff-send-otp` → `lib/notify.js` `otp()` |
| Member/Author Reminder (email + WhatsApp) | `admin-send-reminder`, `admin-abandoned-carts` → `reminder()` |
| New Complaint / Complaint Resolved | `submit-complaint`, `admin-update-complaint` |
| Signed Copy Request | `request-signed-copy` |
| Book Request (Supabase save + email) | `request-book` (now saves the row itself) |
| InvoiceEmail (Odoo PDF) | `admin-peppol-export` → `invoiceEmail()` |
| BookClubInvoice | `verify-book-club-payment` → `bookClubInvoice()` — **Zoho dropped**; Odoo GST PDF attached when available, else the old HTML invoice |
| Book Submission Flow | `submit-book`, `sales-data`, `admin-submit-book` → `lib/book-submission.js` — **Google Sheet log dropped** |
| Forgot password / Top-up invoice / New-subscription notify | `forgot-password`, `staff-forgot-password`, `verify-topup-payment`, `save-subscription` (no export existed → emails written fresh, same look) |
| Customer Support Agent (Kitty) + Order Lookup + Book Search | `chat-support` (Claude Haiku + tools, memory in Supabase) |
| Order Confirmation WorkFlow | **new** `shopify-order-created` (Shopify webhook) |
| Abandoned Cart Recovery | **new** `abandoned-cart-recovery` (scheduled, every 30 min) |
| Daily Low Stock Report | **new** `low-stock-report` (scheduled, 08:00 IST) |
| WhatsApp Inbound Reply Handler | **new** `whatsapp-webhook` |

Email HTML for ported flows is copied verbatim from the n8n nodes into
`netlify/functions/lib/n8n-ported/` (the original exports are in `n8n-archive/`).

## Before you deploy — checklist

1. **Gmail app password** — on yellowfeatherbookstore@gmail.com: Google Account →
   Security → 2-Step Verification → App passwords → create one.
2. **Netlify env vars** (production *and* staging):
   - `GMAIL_USER` = yellowfeatherbookstore@gmail.com
   - `GMAIL_APP_PASSWORD` = the 16-character app password
   - `SHOPIFY_WEBHOOK_SECRET` = signing secret of the order webhook (step 4)
   - `WA_VERIFY_TOKEN` = any random string (used again in step 5)
   - optional: `WA_APP_SECRET` (Meta app secret, enables WhatsApp signature checks),
     `STORE_NOTIFY_EMAIL`, `MAIL_FROM_NAME`, `SHOPIFY_LOCATION_ID`, `CHAT_MODEL`
   - already set and still used: `ANTHROPIC_API_KEY`, `WA_TOKEN`, `WA_PHONE_NUMBER_ID`,
     `SHOPIFY_ADMIN_TOKEN`, `SUPABASE_*`
3. **Supabase** — run `supabase/migrations/chat_messages.sql` (chat memory).
4. **Shopify** — Settings → Notifications → Webhooks: change the order webhook that
   pointed at n8n (`…/webhook/5a82c331-…`) to
   `https://yellowfeather.netlify.app/.netlify/functions/shopify-order-created (Shopify rejects the store's own domains)`
   and copy the signing secret shown there into `SHOPIFY_WEBHOOK_SECRET`.
   Handled orders get the tag `yfb-confirmation-sent` (prevents duplicate emails on retries).
5. **Meta / WhatsApp** — App dashboard → WhatsApp → Configuration → Webhook: callback
   URL `https://yellowfeather.netlify.app/.netlify/functions/whatsapp-webhook`, verify
   token = `WA_VERIFY_TOKEN`.
6. Deploy (Netlify installs `nodemailer` from the new `package.json`).
7. Smoke test: request an OTP, file a test complaint, ask the chat "track my order",
   place a test order.
8. **Only then** deactivate the n8n workflows (keep them a week as a fallback) and
   delete the old `N8N_*` env vars.

## Behaviour changes worth knowing

- Emails are now awaited inside the function instead of fire-and-forget, so they
  actually send before the function freezes (fire-and-forget calls could be lost).
- Book submission uses `salePrice` when sent (n8n always used MRP × 0.85), and a
  duplicate title no longer overwrites the existing product's tags/vendor.
- Chat prompt corrected: Book Club ₹99/year (was ₹499), shipping shown at checkout
  (was "free above ₹499"), real WhatsApp number. Review `SYSTEM_PROMPT` in
  `chat-support.js` for other benefits wording.
- Chat book search uses Shopify relevance search (n8n only matched exact titles).
- Order-confirmation recommendations use Claude Haiku (falls back to OpenAI
  `gpt-4o-mini` if only `OPENAI_API_KEY` is set).
- WhatsApp delivery/read status callbacks no longer produce blank emails.
- `author-portal.html`: a failed quota check used to throw (undefined `N8N_FORM_URL`);
  it now opens the submit form.
