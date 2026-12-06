// Scheduled every 30 min (see netlify.toml). Replaces the n8n "Abandoned Cart
// Recovery" workflow: checkouts last updated 61–91 minutes ago get a recovery
// email + WhatsApp, and the store gets a WhatsApp alert for each.
//
// Env: SHOPIFY_DOMAIN, SHOPIFY_ADMIN_TOKEN, WA_TOKEN, GMAIL_USER, GMAIL_APP_PASSWORD

const CODE = require('./lib/n8n-ported/code-nodes');
const { sendNode } = require('./lib/notify');
const wa = require('./lib/whatsapp');

const SHOPIFY_DOMAIN = process.env.SHOPIFY_DOMAIN || 'zgqk4e-1m.myshopify.com';

async function handleCart(c) {
  const jobs = [];
  if (c.hasPhone) {
    jobs.push(wa.sendTemplate(c.phone, 'abandoned_cart_recovery', {
      language: 'en_GB',
      params: { customer_name: c.firstName, book_list: c.bookList, cart_url: c.cartUrl },
    }));
  }
  if (c.hasEmail) {
    jobs.push((async () => {
      const [withHtml] = await CODE['abandonedCart/Build Email HTML'](c);
      return sendNode('abandonedCart/Send Recovery Email', withHtml);
    })());
  }
  // Internal alert to the store's WhatsApp
  jobs.push(wa.sendTemplate(wa.STORE_WA_PHONE, 'cart_alert_internal', {
    language: 'en_GB',
    params: {
      customer_name: c.firstName,
      contact_info:  c.hasPhone ? c.phone : (c.hasEmail ? c.email : 'N/A'),
      book_list:     c.bookList,
      total:         c.total || 'N/A',
      cart_url:      c.cartUrl,
    },
  }));
  return Promise.allSettled(jobs);
}

exports.handler = async () => {
  if (!process.env.SHOPIFY_ADMIN_TOKEN) {
    console.error('abandoned-cart-recovery: SHOPIFY_ADMIN_TOKEN not set');
    return { statusCode: 200 };
  }
  // "Calculate Time Window" — running every 30 min, each checkout falls in this window once
  const now = Date.now();
  const updatedAtMax = new Date(now - 61 * 60 * 1000).toISOString();
  const updatedAtMin = new Date(now - 91 * 60 * 1000).toISOString();

  const res = await fetch(
    `https://${SHOPIFY_DOMAIN}/admin/api/2024-01/checkouts.json?updated_at_min=${updatedAtMin}&updated_at_max=${updatedAtMax}&limit=50`,
    { headers: { 'X-Shopify-Access-Token': process.env.SHOPIFY_ADMIN_TOKEN } }
  );
  if (!res.ok) {
    console.error('abandoned-cart-recovery: Shopify', res.status, (await res.text()).slice(0, 200));
    return { statusCode: 200 };
  }

  const carts = await CODE['abandonedCart/Extract Eligible Checkouts'](await res.json());
  await Promise.all(carts.map(handleCart));   // parallel: scheduled functions have a 30 s limit
  console.log(`abandoned-cart-recovery: notified ${carts.length} cart(s)`);
  return { statusCode: 200 };
};
