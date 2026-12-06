// Shopify "Order creation" webhook → confirmation email with AI book
// recommendations + WhatsApp confirmation. Replaces the n8n "Order Confirmation
// WorkFlow". Point the Shopify webhook that used to hit n8n at:
//   https://yellowfeather.netlify.app/.netlify/functions/shopify-order-created (Shopify rejects the store's own domains)
//
// Shopify waits only 5 s and retries on timeout, so the order is tagged
// `yfb-confirmation-sent` before the slow work starts; a retry sees the tag and
// exits — the customer never gets two emails.
//
// Env: SHOPIFY_WEBHOOK_SECRET (signing secret of that webhook — required),
//      SHOPIFY_DOMAIN, SHOPIFY_ADMIN_TOKEN, ANTHROPIC_API_KEY (recommendations;
//      falls back to OPENAI_API_KEY), WA_TOKEN, GMAIL_USER, GMAIL_APP_PASSWORD

const crypto = require('crypto');
const { runCode, sendNode } = require('./lib/notify');
const wa = require('./lib/whatsapp');

const SHOPIFY_DOMAIN = process.env.SHOPIFY_DOMAIN || 'zgqk4e-1m.myshopify.com';
const SHOPIFY_TOKEN  = process.env.SHOPIFY_ADMIN_TOKEN;
const API            = `https://${SHOPIFY_DOMAIN}/admin/api/2024-01`;
const SENT_TAG       = 'yfb-confirmation-sent';

// Prompt copied from the n8n "Get AI Book Recommendations" node.
const REC_SYSTEM = "You are a book recommendation engine for Yellow Feather Books (yellowfeatherbookstore.in). You will be given a list of books available in the store, and a book the customer just purchased. Your job is to recommend exactly 3 books from the store catalog that are most similar or complementary to what the customer bought.\n\nRules:\n- You MUST only recommend books that appear in the provided store catalog.\n- Do NOT invent or suggest books not in the list.\n- For the author field, use your knowledge of the book to provide the real author name. If you do not know the author, leave it as an empty string.\n- Respond ONLY with a valid JSON array, no markdown, no explanation.\n- Each object must have: title (exact title from catalog), author (real author name from your knowledge), description (1 compelling sentence), handle (exact handle from catalog).";

function verifyHmac(event) {
  const secret = process.env.SHOPIFY_WEBHOOK_SECRET;
  if (!secret) return false;
  const header = event.headers['x-shopify-hmac-sha256'] || event.headers['X-Shopify-Hmac-Sha256'] || '';
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64') : Buffer.from(event.body || '', 'utf8');
  const digest = crypto.createHmac('sha256', secret).update(raw).digest('base64');
  const a = Buffer.from(digest), b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const sh = (path, opts = {}) => fetch(`${API}${path}`, {
  ...opts, headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN, 'Content-Type': 'application/json' },
});

// Returns true if this invocation claimed the order (i.e. it hasn't been handled yet).
async function claimOrder(orderId) {
  const res = await sh(`/orders/${orderId}.json?fields=id,tags`);
  if (!res.ok) return true;  // can't check — better to send than to skip
  const { order } = await res.json();
  const tags = (order.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  if (tags.includes(SENT_TAG)) return false;
  await sh(`/orders/${orderId}.json`, {
    method: 'PUT', body: JSON.stringify({ order: { id: orderId, tags: [...tags, SENT_TAG].join(', ') } }),
  }).catch(e => console.warn('order tag failed:', e.message));
  return true;
}

async function withTimeout(promise, ms) {
  let t; const timer = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); });
  try { return await Promise.race([promise, timer]); } finally { clearTimeout(t); }
}

// Returns an OpenAI-shaped response so the ported n8n parser works unchanged.
async function getRecommendations(order) {
  const user = `Customer purchased: ${order.bookList}\n\nStore catalog (${order.totalProducts} books):\n${order.catalogString}\n\nRecommend 3 books from this catalog the customer would enjoy next.`;
  try {
    if (process.env.ANTHROPIC_API_KEY) {
      const res = await withTimeout(fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-haiku-4-5', max_tokens: 700, temperature: 0.5, system: REC_SYSTEM, messages: [{ role: 'user', content: user }] }),
      }), 8000);
      const data = await res.json();
      const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
      return { choices: [{ message: { content: text || '[]' } }] };
    }
    if (process.env.OPENAI_API_KEY) {
      const res = await withTimeout(fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-4o-mini', temperature: 0.5, messages: [{ role: 'system', content: REC_SYSTEM }, { role: 'user', content: user }] }),
      }), 8000);
      return await res.json();
    }
  } catch (e) {
    console.warn('recommendations failed, using fallback:', e.message);
  }
  return { choices: [{ message: { content: '[]' } }] };   // parser falls back to "Explore Our Collection"
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
  if (!verifyHmac(event)) {
    console.error('shopify-order-created: bad or missing HMAC (is SHOPIFY_WEBHOOK_SECRET set?)');
    return { statusCode: 401, body: 'Unauthorized' };
  }

  let orderPayload;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
    orderPayload = JSON.parse(raw);
  } catch { return { statusCode: 400, body: 'Bad JSON' }; }

  try {
    if (SHOPIFY_TOKEN && orderPayload.id && !(await claimOrder(orderPayload.id))) {
      return { statusCode: 200, body: 'already handled' };
    }

    // n8n chain, node for node
    const details = await runCode('orderConfirmation/Extract Order Details', { body: orderPayload });
    const catRes  = await sh('/products.json?fields=title,handle,vendor&limit=250');
    const catalog = catRes.ok ? await catRes.json() : { products: [] };
    const withCat = await runCode('orderConfirmation/Build Catalog for AI', catalog, { 'Extract Order Details': details });
    const aiRaw   = await getRecommendations(withCat);
    const final   = await runCode('orderConfirmation/Parse Recommendations & Build Email', aiRaw, { 'Build Catalog for AI': withCat });

    const [mail, whatsapp] = await Promise.all([
      final.email ? sendNode('orderConfirmation/Send Confirmation Email', final) : Promise.resolve({ success: false }),
      final.waPhone && final.waPhone.length >= 12
        ? wa.sendTemplate(final.waPhone, 'order_confirmation', {
            language: 'en_GB',
            params: { customer_name: final.firstName, order_id: final.orderNumber, order_total: final.orderTotal },
          })
        : Promise.resolve({ success: false }),
    ]);
    console.log(`order ${details.orderNumber}: email=${mail.success} whatsapp=${whatsapp.success}`);
    return { statusCode: 200, body: 'ok' };
  } catch (e) {
    console.error('shopify-order-created failed:', e.message);
    return { statusCode: 200, body: 'error logged' };  // don't make Shopify retry into duplicates
  }
};
