// lib/mailer.js
// Sends email through the Yellow Feather Gmail account over SMTP (replaces the
// n8n Gmail nodes).
//
// Env:
//   GMAIL_USER          yellowfeatherbookstore@gmail.com
//   GMAIL_APP_PASSWORD  16-char Google app password (Google Account → Security →
//                       2-Step Verification → App passwords). Spaces are ignored.
//   MAIL_FROM_NAME      optional display name (default "Yellow Feather Books")
//   STORE_NOTIFY_EMAIL  optional internal inbox (default yellowfeatherbookstore@gmail.com)

const nodemailer = require('nodemailer');

const STORE_EMAIL = process.env.STORE_NOTIFY_EMAIL || 'yellowfeatherbookstore@gmail.com';

let transporter = null;
function getTransporter() {
  if (transporter) return transporter;
  const user = process.env.GMAIL_USER;
  const pass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  if (!user || !pass) return null;
  transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
  });
  return transporter;
}

function isConfigured() {
  return !!(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
}

/**
 * sendMail({ to, subject, html, text?, attachments?, replyTo? })
 * attachments: [{ filename, content (Buffer|string), contentType?, encoding? }]
 * Returns { success, messageId? , error? } — never throws.
 */
async function sendMail({ to, subject, html, text, attachments, replyTo }) {
  const t = getTransporter();
  if (!t) {
    console.error('mailer: GMAIL_USER / GMAIL_APP_PASSWORD not set — email not sent:', subject);
    return { success: false, error: 'Email service not configured' };
  }
  if (!to) return { success: false, error: 'No recipient' };
  try {
    const fromName = process.env.MAIL_FROM_NAME || 'Yellow Feather Books';
    const info = await t.sendMail({
      from: `"${fromName}" <${process.env.GMAIL_USER}>`,
      to, subject, html, text, attachments, replyTo,
    });
    return { success: true, messageId: info.messageId };
  } catch (e) {
    console.error('mailer: send failed:', subject, '→', e.message);
    return { success: false, error: e.message };
  }
}

module.exports = { sendMail, isConfigured, STORE_EMAIL };
