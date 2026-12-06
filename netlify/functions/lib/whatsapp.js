// lib/whatsapp.js
// WhatsApp Cloud API helpers (replaces the n8n "Send WhatsApp" HTTP nodes).
//
// Env: WA_TOKEN (Meta permanent token), WA_PHONE_NUMBER_ID (default 1178132198705778)

const WA_PHONE_ID    = process.env.WA_PHONE_NUMBER_ID || '1178132198705778';
const WA_API_VERSION = 'v20.0';
const STORE_WA_PHONE = '919400448000';

/** Normalise an Indian phone number to 91XXXXXXXXXX. Returns '' if unusable. */
function normalizePhone(raw) {
  const digits = String(raw || '').replace(/[^0-9]/g, '').replace(/^0+/, '');
  if (digits.length === 10) return '91' + digits;
  return digits;
}

async function send(payload) {
  const token = process.env.WA_TOKEN;
  if (!token) {
    console.warn('whatsapp: WA_TOKEN not set — message skipped');
    return { success: false, error: 'WhatsApp not configured' };
  }
  try {
    const res = await fetch(`https://graph.facebook.com/${WA_API_VERSION}/${WA_PHONE_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error('whatsapp: send failed', res.status, JSON.stringify(data).slice(0, 300));
      return { success: false, error: data?.error?.message || `HTTP ${res.status}` };
    }
    return { success: true, data };
  } catch (e) {
    console.error('whatsapp: send error', e.message);
    return { success: false, error: e.message };
  }
}

/**
 * sendTemplate(to, name, { language: 'en', params: { customer_name: 'Asha' } })
 * params are sent as named body parameters, as in the n8n flows.
 */
function sendTemplate(to, name, { language = 'en', params = {} } = {}) {
  const phone = normalizePhone(to);
  if (phone.length < 10) return Promise.resolve({ success: false, error: 'No valid phone' });
  const parameters = Object.entries(params).map(([parameter_name, text]) => ({
    type: 'text', parameter_name, text: String(text ?? ''),
  }));
  return send({
    to: phone,
    type: 'template',
    template: {
      name,
      language: { code: language },
      components: parameters.length ? [{ type: 'body', parameters }] : [],
    },
  });
}

function sendText(to, body) {
  const phone = normalizePhone(to);
  if (phone.length < 10) return Promise.resolve({ success: false, error: 'No valid phone' });
  return send({ to: phone, type: 'text', text: { body } });
}

module.exports = { sendTemplate, sendText, normalizePhone, STORE_WA_PHONE };
