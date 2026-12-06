// Sends a reminder email + WhatsApp to a member or author.
// POST { adminEmail, adminKey, to, toName, phone, subject, bodyText }
//
// Uses lib/notify.js reminder(): email via Gmail SMTP, WhatsApp via WA_TOKEN.
// Payload: { to, toName, phone, subject, bodyText, type }
// and handles both email and WhatsApp sending.

const crypto       = require('crypto');
const SUPABASE_URL  = process.env.SUPABASE_URL;
const SUPABASE_KEY  = process.env.SUPABASE_KEY;

const cors = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body, status = 200) => ({
  statusCode: status,
  headers: { ...cors, 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

async function verifyAdmin(email, adminKey) {
  const res  = await fetch(
    `${SUPABASE_URL}/rest/v1/admins?email=eq.${encodeURIComponent(email)}&select=password_hash&limit=1`,
    { headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` } }
  );
  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length) return false;
  const expected = crypto.createHash('sha256').update(email + ':' + rows[0].password_hash).digest('hex');
  return expected === adminKey;
}

const notify = require('./lib/notify');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: cors, body: '' };
  if (event.httpMethod !== 'POST')    return json({ success: false, error: 'Method Not Allowed' }, 405);

  const { adminEmail, adminKey, to, toName, phone, subject, bodyText, waText, type, planName } = JSON.parse(event.body || '{}');

  if (!await verifyAdmin(adminEmail, adminKey)) return json({ success: false, error: 'Unauthorized' }, 401);
  if (!to || !subject || !bodyText) return json({ success: false, error: 'to, subject and bodyText are required' }, 400);

  try {
    const result = await notify.reminder({
      to, toName,
      phone:     phone    || null,
      subject,
      bodyText,
      waText:    waText   || bodyText,
      planName:  planName || '',
      type:      type     || 'general'
    });
    if (!result.success) return json({ success: false, error: result.error || 'Email failed' });
    return json({ success: true, email: result.email, whatsapp: result.whatsapp });

  } catch(e) {
    return json({ success: false, error: e.message }, 500);
  }
};
