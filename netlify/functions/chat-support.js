// Customer support chat ("Kitty") — replaces the n8n AI Agent workflow.
// Claude Haiku with two tools (order status, book search) and per-session memory.
// Used by the website widget (index.html) and the mobile app (ChatWidget.tsx).
//
// POST { message, sessionId }  →  { reply }
//
// Env: ANTHROPIC_API_KEY, SHOPIFY_DOMAIN, SHOPIFY_ADMIN_TOKEN,
//      SUPABASE_URL, SUPABASE_SERVICE_KEY (for chat memory — see
//      supabase/migrations/chat_messages.sql; without the table the bot still
//      works, just without memory of earlier turns)

const { runCode } = require('./lib/notify');

const MODEL          = process.env.CHAT_MODEL || 'claude-haiku-4-5';
const MEMORY_TURNS   = 10;      // n8n "Window Buffer Memory" contextWindowLength
const MAX_TOOL_LOOPS = 4;
const SHOPIFY_DOMAIN = process.env.SHOPIFY_DOMAIN || 'zgqk4e-1m.myshopify.com';
const SHOPIFY_TOKEN  = process.env.SHOPIFY_ADMIN_TOKEN;
const SUPABASE_URL   = process.env.SUPABASE_URL;
const SB_KEY         = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY;

// System prompt from the n8n agent. Corrected: Book Club price (₹99/year, per
// verify-book-club-payment.js), shipping (slab-based now) and the WhatsApp number.
const SYSTEM_PROMPT = `You are a friendly and helpful customer support assistant for Yellow Feather Books (yellowfeatherbookstore.in), an online bookstore based in Kerala, India specialising in Malayalam and English books.

Your name is Kitty 📚.

You help customers with:
- Order status and tracking
- Book availability and recommendations
- Yellow Feather Book Club membership (₹99/year — discounts on books, curated monthly picks, exclusive access)
- Return and exchange policy (7-day return for damaged/wrong items, contact yellowfeatherbookstore@gmail.com)
- Shipping (3-7 business days across India; the shipping charge for each order is shown at checkout)
- Payment methods (UPI, cards, net banking via Razorpay)
- General book queries

IMPORTANT RULES:
- Be warm, concise, and helpful
- For order status, ask for the order number or registered email
- For book availability, use the search tool
- If you cannot resolve an issue, ask the customer to email yellowfeatherbookstore@gmail.com or WhatsApp +91-9400448000
- Always respond in the same language the customer uses (Malayalam or English)
- Keep responses short — this is a chat widget, not an email`;

const TOOLS = [
  {
    name: 'check_order_status',
    description: "Look up the status of a customer's order by order number or email address. Use this when a customer asks about their order, delivery, or tracking.",
    input_schema: {
      type: 'object',
      properties: {
        orderNumber: { type: 'string', description: 'Order number, e.g. #YFBS1234' },
        email:       { type: 'string', description: 'Email address used at checkout' },
      },
    },
  },
  {
    name: 'search_books',
    description: 'Search the Yellow Feather Books catalogue for a book by title, author, or genre. Returns book title, author, price, and availability.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Title, author or genre to search for' } },
      required: ['query'],
    },
  },
];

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

// ── Tools ────────────────────────────────────────────────────────────────────

async function checkOrderStatus({ orderNumber, email }) {
  if (!SHOPIFY_TOKEN) return 'Order lookup is unavailable right now.';
  if (!orderNumber && !email) return 'Please ask the customer for their order number or the email used at checkout.';
  const base = `https://${SHOPIFY_DOMAIN}/admin/api/2025-04/orders.json`;
  const fields = 'name,email,financial_status,fulfillment_status,created_at,line_items,fulfillments';
  const tryFetch = async (name) => {
    const qs = new URLSearchParams({ status: 'any', fields, limit: '1' });
    if (name)  qs.set('name', name);
    if (email) qs.set('email', email.trim());
    const res = await fetch(`${base}?${qs}`, { headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN } });
    return res.ok ? res.json() : { orders: [] };
  };
  let num = orderNumber ? String(orderNumber).trim() : '';
  let data = await tryFetch(num);
  if (!data.orders?.length && num && !num.startsWith('#')) data = await tryFetch('#' + num);
  const out = await runCode('orderLookup/Format Order Result', data);   // n8n formatter, verbatim
  return out.result;
}

async function searchBooks({ query }) {
  if (!SHOPIFY_TOKEN) return 'Book search is unavailable right now.';
  const gql = `query($q: String!) {
    products(first: 5, query: $q, sortKey: RELEVANCE) {
      edges { node { title tags status
        variants(first: 1) { edges { node { price compareAtPrice inventoryQuantity inventoryItem { tracked } } } } } }
    } }`;
  const res = await fetch(`https://${SHOPIFY_DOMAIN}/admin/api/2025-04/graphql.json`, {
    method: 'POST',
    headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: gql, variables: { q: `${query} status:active` } }),
  });
  const data = await res.json().catch(() => ({}));
  // Reshape to the REST shape the n8n "Format Book Results" node expects.
  const products = (data?.data?.products?.edges || []).map(({ node }) => {
    const v = node.variants?.edges?.[0]?.node;
    return {
      title: node.title,
      tags: (node.tags || []).join(', '),
      variants: v ? [{
        price: v.price,
        compare_at_price: v.compareAtPrice,
        inventory_quantity: v.inventoryQuantity,
        inventory_management: v.inventoryItem?.tracked ? 'shopify' : null,
      }] : [],
    };
  });
  const out = await runCode('bookSearch/Format Book Results', { products });   // n8n formatter, verbatim
  return out.result;
}

async function runTool(name, input) {
  try {
    if (name === 'check_order_status') return await checkOrderStatus(input || {});
    if (name === 'search_books')       return await searchBooks(input || {});
    return `Unknown tool ${name}`;
  } catch (e) {
    console.error(`chat tool ${name} failed:`, e.message);
    return 'That lookup failed. Suggest the customer email yellowfeatherbookstore@gmail.com.';
  }
}

// ── Memory (Supabase chat_messages) ──────────────────────────────────────────

async function loadHistory(sessionId) {
  if (!SUPABASE_URL || !SB_KEY) return [];
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/chat_messages?session_id=eq.${encodeURIComponent(sessionId)}` +
      `&select=role,content&order=created_at.desc&limit=${MEMORY_TURNS * 2}`,
      { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } }
    );
    if (!res.ok) return [];
    const rows = (await res.json()).reverse();
    // Anthropic requires the conversation to start with a user turn and alternate.
    const msgs = [];
    for (const r of rows) {
      if (!msgs.length && r.role !== 'user') continue;
      if (msgs.length && msgs[msgs.length - 1].role === r.role) msgs[msgs.length - 1].content += '\n' + r.content;
      else msgs.push({ role: r.role, content: r.content });
    }
    if (msgs.length && msgs[msgs.length - 1].role === 'user') msgs.pop();
    return msgs;
  } catch { return []; }
}

async function saveTurn(sessionId, userText, replyText) {
  if (!SUPABASE_URL || !SB_KEY) return;
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/chat_messages`, {
      method: 'POST',
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify([
        { session_id: sessionId, role: 'user',      content: userText },
        { session_id: sessionId, role: 'assistant', content: replyText },
      ]),
    });
  } catch (e) { console.warn('chat memory save failed:', e.message); }
}

// ── Claude agent loop ────────────────────────────────────────────────────────

async function callClaude(messages) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 600, system: SYSTEM_PROMPT, tools: TOOLS, messages }),
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

async function agent(history, userText) {
  const messages = [...history, { role: 'user', content: userText }];
  for (let i = 0; i <= MAX_TOOL_LOOPS; i++) {
    const resp = await callClaude(messages);
    const text = (resp.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    const toolUses = (resp.content || []).filter(b => b.type === 'tool_use');
    if (resp.stop_reason !== 'tool_use' || !toolUses.length || i === MAX_TOOL_LOOPS) {
      return text || 'Sorry, I could not process your request.';
    }
    messages.push({ role: 'assistant', content: resp.content });
    const results = await Promise.all(toolUses.map(async (t) => ({
      type: 'tool_result', tool_use_id: t.id, content: String(await runTool(t.name, t.input)),
    })));
    messages.push({ role: 'user', content: results });
  }
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: cors, body: '' };
  if (event.httpMethod !== 'POST')    return json({ error: 'Method Not Allowed' }, 405);
  if (!process.env.ANTHROPIC_API_KEY) return json({ error: 'Chat service not configured' }, 503);

  let message, sessionId;
  try {
    ({ message, sessionId } = JSON.parse(event.body || '{}'));
  } catch {
    return json({ error: 'Invalid request' }, 400);
  }

  if (!message?.trim()) return json({ error: 'Message is required' }, 400);
  const text = message.trim().slice(0, 2000);
  const sid  = String(sessionId || 'anonymous').slice(0, 120);

  try {
    const history = sid === 'anonymous' ? [] : await loadHistory(sid);
    const reply = await agent(history, text);
    if (sid !== 'anonymous') await saveTurn(sid, text, reply);
    return json({ reply });
  } catch (e) {
    console.error('chat-support error:', e.message);
    return json({ reply: 'Sorry, our chat service is temporarily unavailable. Please try again shortly.' });
  }
};
