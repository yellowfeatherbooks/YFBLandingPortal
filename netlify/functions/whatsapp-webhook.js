// Meta WhatsApp Cloud API webhook. Replaces the n8n "WhatsApp Inbound Reply
// Handler": customer replies are forwarded to the store inbox by email.
// In Meta → WhatsApp → Configuration, set the callback URL to:
//   https://yellowfeather.netlify.app/.netlify/functions/whatsapp-webhook
// and the verify token to WA_VERIFY_TOKEN.
//
// Env: WA_VERIFY_TOKEN (any secret string you choose — required for verification),
//      WA_APP_SECRET (Meta app secret; when set, payload signatures are checked),
//      GMAIL_USER, GMAIL_APP_PASSWORD

const crypto = require('crypto');
const { runCode, sendNode } = require('./lib/notify');

function validSignature(event) {
  const secret = process.env.WA_APP_SECRET;
  if (!secret) return true;   // signature check is opt-in
  const header = event.headers['x-hub-signature-256'] || '';
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64') : Buffer.from(event.body || '', 'utf8');
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

exports.handler = async (event) => {
  // Verification handshake (GET)
  if (event.httpMethod === 'GET') {
    const q = event.queryStringParameters || {};
    const expected = process.env.WA_VERIFY_TOKEN;
    if (q['hub.mode'] === 'subscribe' && q['hub.challenge'] && expected && q['hub.verify_token'] === expected) {
      return { statusCode: 200, headers: { 'Content-Type': 'text/plain' }, body: q['hub.challenge'] };
    }
    return { statusCode: 403, body: 'Forbidden' };
  }
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
  if (!validSignature(event))      return { statusCode: 401, body: 'Bad signature' };

  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
    const body = JSON.parse(raw || '{}');
    const d = await runCode('waInbound/Parse & Build Email', { body });
    // Delivery/read status callbacks carry no message — n8n emailed those as blanks; skip them.
    if (!d.skip) await sendNode('waInbound/Email WhatsApp Reply', d);
  } catch (e) {
    console.error('whatsapp-webhook error:', e.message);
  }
  // Always 200 so Meta doesn't retry or disable the webhook
  return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'ok' }) };
};
