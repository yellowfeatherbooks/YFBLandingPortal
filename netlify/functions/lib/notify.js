// lib/notify.js
// In-process replacements for the n8n webhook workflows. Each function takes the
// exact payload the old N8N_*_URL webhook received, so call sites only swap
// `fetch(N8N_URL, { body: JSON.stringify(payload) })` for `notify.x(payload)`.
//
// Email HTML for ported flows comes verbatim from the n8n nodes (lib/n8n-ported).
// Every function resolves to { success, ... } and never throws.

const { sendMail, STORE_EMAIL } = require('./mailer');
const wa    = require('./whatsapp');
const CODE  = require('./n8n-ported/code-nodes');
const EMAIL = require('./n8n-ported/email-nodes');

const N8N_STORE_EMAIL = 'yellowfeatherbookstore@gmail.com';
const LOGO_URL = 'https://yellowfeatherbooks.com/logo-landscape.png';

// Run a ported n8n Code node; returns its first output item's json.
async function runCode(key, input, nodes) {
  const out = await CODE[key](input, nodes);
  return out[0] || {};
}

// Send the email defined by a ported n8n Gmail node.
function sendNode(key, $json, nodes = {}, extra = {}) {
  const n = EMAIL[key];
  let to = n.to($json, nodes);
  if (to === N8N_STORE_EMAIL) to = STORE_EMAIL;
  return sendMail({ to, subject: n.subject($json, nodes), html: n.html($json, nodes), ...extra });
}

const safe = (fn) => async (payload = {}) => {
  try { return await fn(payload); }
  catch (e) { console.error('notify error:', e.message); return { success: false, error: e.message }; }
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// House layout for the emails that had no export in the repo (same look as the rest).
function layout(inner) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif;">
<div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,0.08);">
  <div style="background:#1a1a2e;padding:24px 32px;text-align:center;">
    <img src="${LOGO_URL}" alt="Yellow Feather Books" height="44" style="display:block;margin:0 auto;"/>
  </div>
  <div style="padding:36px 32px;font-size:15px;color:#333;line-height:1.7;">${inner}</div>
  <div style="background:#f5f0e8;padding:16px 32px;font-size:12px;color:#888;text-align:center;border-top:1px solid #e5e0d8;line-height:1.8;">
    Yellow Feather Books &nbsp;&middot;&nbsp;
    <a href="https://yellowfeatherbooks.com" style="color:#C9922A;">yellowfeatherbooks.com</a>
  </div>
</div></body></html>`;
}
const row = (k, v) => `<tr style="border-top:1px solid #e5e0d8;"><td style="padding:10px 0;color:#666;width:150px;">${esc(k)}</td><td style="padding:10px 0;font-weight:600;color:#1a1a2e;">${esc(v)}</td></tr>`;
const table = (rows) => `<table style="width:100%;border-collapse:collapse;font-size:14px;margin:8px 0 20px;">${rows.join('')}</table>`;
const button = (href, label) => `<p style="text-align:center;margin:28px 0;"><a href="${esc(href)}" style="display:inline-block;background:#C9922A;color:#fff;font-weight:700;padding:12px 28px;border-radius:8px;text-decoration:none;">${esc(label)}</a></p>`;

// ── Ported 1:1 from n8n exports ──────────────────────────────────────────────

/** N8N_OTP_URL — { to, toName, otp } */
const otp = safe(async (p) => {
  const d = await runCode('otp/Build OTP Email', { body: p });
  return sendNode('otp/Send OTP Email', d);
});

/** N8N_REMINDER_URL — { to, toName, phone, subject, bodyText, waText, planName, type } */
const reminder = safe(async (p) => {
  const d = await runCode('reminder/Extract Fields', { body: p });
  const email = await sendNode('reminder/Send Reminder Email', d);
  let whatsapp = { success: false, skipped: true };
  if (d.hasPhone) {
    whatsapp = d.waTemplateName
      ? await wa.sendTemplate(d.waPhone, d.waTemplateName, {
          language: 'en',
          params: d.type === 'author'
            ? { customer_name: d.firstName, plan_name: d.planName }
            : { customer_name: d.firstName },
        })
      : await wa.sendText(d.waPhone, d.waText || d.bodyText);
  }
  return { success: email.success, error: email.error, email: email.success, whatsapp: whatsapp.success };
});

/** N8N_COMPLAINT_NEW_URL — { id, name, email, phone, order_number, category, subject, message } */
const complaintNew = safe(async (p) => {
  const d = await runCode('complaintNew/Build Notification Email', { body: p });
  return sendNode('complaintNew/Notify Store Team', d, {}, p.email ? { replyTo: p.email } : {});
});

/** N8N_COMPLAINT_RESOLVED_URL — { id, email, name, subject, resolution } */
const complaintResolved = safe(async (p) => {
  const d = await runCode('complaintResolved/Build Resolution Email', { body: p });
  return sendNode('complaintResolved/Send Resolution Email', d);
});

/** N8N_SIGNED_COPY_URL — { member_email, member_name, book_title, author_name, notes } */
const signedCopy = safe(async (p) => sendNode('signedCopy/Send Notification Email', { body: p }));

/** N8N_BOOK_REQUEST_URL (email part only — the caller saves the row) */
const bookRequest = safe(async (p) => {
  const d = await runCode('bookRequest/Build Notification Email', { body: p });
  return sendNode('bookRequest/Notify Store Team', d, {}, p.email ? { replyTo: p.email } : {});
});

/** N8N_INVOICE_EMAIL_URL — { to, toName, invoiceNumber, pdfBase64, filename } */
const invoiceEmail = safe(async (p) => {
  const d = await runCode('invoiceEmail/Build Email + Attachment', { body: p });
  const attachments = p.pdfBase64 ? [{
    filename: p.filename || `${p.invoiceNumber || 'invoice'}.pdf`,
    content: Buffer.from(p.pdfBase64, 'base64'),
    contentType: 'application/pdf',
  }] : [];
  return sendNode('invoiceEmail/Email Invoice PDF via Gmail', d, {}, { attachments });
});

/**
 * N8N_BOOK_CLUB_INVOICE_URL — { email, name, phone, razorpay_payment_id, razorpay_order_id,
 *                               odoo_invoice_number, odoo_invoice_pdf_base64 }
 * Zoho Books is dropped: the Odoo GST invoice PDF is attached when present,
 * otherwise the HTML invoice the n8n flow generated is emailed as before.
 */
const bookClubInvoice = safe(async (p) => {
  const body = p;
  const inv = await runCode('bookClub/Generate Invoice HTML', { body });
  const invoiceNumber = p.odoo_invoice_number || inv.invoiceNumber;
  const nodes = {
    'Book Club Invoice Webhook': { body },
    'Generate Invoice HTML': inv,
    'HTTP Request': { invoice: { invoice_number: invoiceNumber } }, // was Zoho's response
  };

  let invoiceP;
  if (p.odoo_invoice_pdf_base64) {
    const d = await runCode('invoiceEmail/Build Email + Attachment', {
      body: { to: p.email, toName: p.name, invoiceNumber },
    });
    invoiceP = sendMail({
      to: p.email,
      subject: EMAIL['bookClub/Email Invoice via Gmail'].subject(inv, nodes),
      html: d.html,
      attachments: [{
        filename: `${String(invoiceNumber).replace(/[\/\\]/g, '-')}.pdf`,
        content: Buffer.from(p.odoo_invoice_pdf_base64, 'base64'),
        contentType: 'application/pdf',
      }],
    });
  } else {
    invoiceP = sendNode('bookClub/Email Invoice via Gmail', inv, nodes);
  }

  // Send everything in parallel to keep the payment-verify response fast.
  const [invoiceRes, welcome, internal, whatsapp] = await Promise.all([
    invoiceP,
    sendNode('bookClub/Send a message', inv, nodes),
    sendNode('bookClub/Notify Internal Team', inv, nodes),
    p.phone
      ? wa.sendTemplate(p.phone, 'book_club_welcome', { language: 'en', params: { customer_name: p.name || '' } })
      : Promise.resolve({ success: false }),
  ]);
  return { success: invoiceRes.success, invoice: invoiceRes.success, welcome: welcome.success, internal: internal.success, whatsapp: whatsapp.success };
});

// ── Flows with no export in the repo (written fresh from their payloads) ─────

/** N8N_FORGOT_URL — { email, reset_link, name? } */
const forgotPassword = safe(async (p) => {
  const first = esc((p.name || p.email.split('@')[0]).split(' ')[0]);
  const html = layout(`
    <p style="margin:0 0 16px;">Hello <strong>${first}</strong>,</p>
    <p style="margin:0 0 16px;">We received a request to reset your Yellow Feather Books password. Click the button below to choose a new one.</p>
    ${button(p.reset_link, 'Reset my password')}
    <p style="margin:0 0 8px;font-size:13px;color:#888;">This link expires in 1 hour. If the button doesn't work, copy this address into your browser:</p>
    <p style="margin:0 0 16px;font-size:12px;color:#888;word-break:break-all;">${esc(p.reset_link)}</p>
    <p style="margin:0;font-size:13px;color:#888;">If you didn't ask for this, you can safely ignore this email — your password won't change.</p>`);
  return sendMail({ to: p.email, subject: 'Reset your Yellow Feather Books password', html });
});

/** N8N_TOPUP_INVOICE_URL — { email, slots, razorpay_order_id, razorpay_payment_id, extra_quota } */
const TOPUP_PRICE = { 5: 99, 10: 199 };
const topupInvoice = safe(async (p) => {
  const price = TOPUP_PRICE[Number(p.slots)];
  const details = [
    row('Extra submission slots', p.slots),
    price ? row('Amount paid', `₹${price}`) : '',
    row('Total extra slots now', p.extra_quota),
    row('Payment ID', p.razorpay_payment_id || '—'),
    row('Date', new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })),
  ];
  const customer = await sendMail({
    to: p.email,
    subject: `Payment received — ${p.slots} extra submission slots | Yellow Feather Books`,
    html: layout(`
      <p style="margin:0 0 16px;">Hello,</p>
      <p style="margin:0 0 16px;">Thank you! Your top-up was successful and the extra slots are already available in your author dashboard.</p>
      ${table(details)}
      <p style="margin:0;font-size:13px;color:#888;">Keep this email as your payment receipt.</p>`),
  });
  const internal = await sendMail({
    to: STORE_EMAIL,
    subject: `💳 Author top-up — ${p.slots} slots — ${p.email}`,
    html: layout(`<h2 style="margin:0 0 12px;color:#1a1a2e;">Author slot top-up</h2>${table([row('Author', p.email), ...details, row('Order ID', p.razorpay_order_id || '—')])}`),
  });
  return { success: customer.success, customer: customer.success, internal: internal.success };
});

/** N8N_NEW_SUB_NOTIFY_URL — { email, name, plan_name, amount, subscription_id, payment_id } */
const newSubscription = safe(async (p) => {
  const first = (p.name || p.email.split('@')[0]).split(' ')[0];
  const details = [
    row('Plan', p.plan_name || '—'),
    p.amount ? row('Amount', `₹${p.amount}`) : '',
    row('Subscription ID', p.subscription_id || '—'),
    row('Payment ID', p.payment_id || '—'),
    row('Date', new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })),
  ];
  const customer = await sendMail({
    to: p.email,
    subject: `Welcome aboard — your ${p.plan_name || 'author'} plan is active | Yellow Feather Books`,
    html: layout(`
      <p style="margin:0 0 16px;">Hello <strong>${esc(first)}</strong>,</p>
      <p style="margin:0 0 16px;">Your <strong>${esc(p.plan_name || 'author')}</strong> subscription with Yellow Feather Books is now active. You can start submitting your books from the author dashboard right away.</p>
      ${table(details)}
      ${button('https://yellowfeatherbooks.com/author', 'Open author dashboard')}
      <p style="margin:0;font-size:13px;color:#888;">Questions? Reply to this email or WhatsApp us at +91 94004 48000.</p>`),
  });
  const internal = await sendMail({
    to: STORE_EMAIL,
    subject: `✍️ New author subscription — ${p.plan_name || ''} — ${p.name || p.email}`,
    html: layout(`<h2 style="margin:0 0 12px;color:#1a1a2e;">New author subscription</h2>${table([row('Name', p.name || '—'), row('Email', p.email), ...details])}`),
  });
  return { success: customer.success, customer: customer.success, internal: internal.success };
});

module.exports = {
  otp, reminder, complaintNew, complaintResolved, signedCopy, bookRequest,
  invoiceEmail, bookClubInvoice, forgotPassword, topupInvoice, newSubscription,
  // shared helpers for the scheduled / inbound functions
  runCode, sendNode, esc, layout,
};
