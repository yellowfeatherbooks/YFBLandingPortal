// Signed, read-only "view my orders" token for members who sign in with Email OTP.
//
// OTP logins never get a Shopify customer access token (Shopify only issues one
// for a password), so get-member-orders had no way to identify them. verify-otp
// hands out this token AFTER the OTP is confirmed; get-member-orders checks the
// signature and reads the email from it. Never accept a bare email instead —
// that would let anyone read anyone's orders.
//
// Key: MEMBER_TOKEN_SECRET if set, otherwise derived from the Supabase key, so no
// new env var is required. Changing the key just makes OTP members sign in again.

const crypto = require('crypto');

const PURPOSE = 'member-orders';
const TTL_MS  = 180 * 24 * 60 * 60 * 1000; // 180 days

function key() {
  const secret = process.env.MEMBER_TOKEN_SECRET || process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY;
  if (!secret) throw new Error('No secret available for order tokens');
  return crypto.createHash('sha256').update(`yfb:${PURPOSE}:${secret}`).digest();
}

const sign = (payload) => crypto.createHmac('sha256', key()).update(payload).digest('base64url');

function createOrderToken(email) {
  const payload = Buffer.from(JSON.stringify({
    p: PURPOSE, email: String(email).toLowerCase().trim(), exp: Date.now() + TTL_MS
  })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

// Returns the verified email, or null if the token is forged, malformed or expired.
function verifyOrderToken(token) {
  const [payload, sig, extra] = String(token || '').split('.');
  if (!payload || !sig || extra !== undefined) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(payload));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.p !== PURPOSE || !data.email || !(data.exp > Date.now())) return null;
    return data.email;
  } catch { return null; }
}

module.exports = { createOrderToken, verifyOrderToken };
