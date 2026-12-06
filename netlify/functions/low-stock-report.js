// Scheduled daily 08:00 IST (02:30 UTC, see netlify.toml). Replaces the n8n
// "Daily Low Stock Report": emails the store a list of every variant at 0 or below.
//
// Env: SHOPIFY_DOMAIN, SHOPIFY_ADMIN_TOKEN, GMAIL_USER, GMAIL_APP_PASSWORD

const { runCode, sendNode } = require('./lib/notify');

const SHOPIFY_DOMAIN = process.env.SHOPIFY_DOMAIN || 'zgqk4e-1m.myshopify.com';

async function fetchAllProducts() {
  const base = `https://${SHOPIFY_DOMAIN}/admin/api/2025-01/products.json`;
  let all = [], pageInfo = null;
  for (let page = 0; page < 40; page++) {
    const url = `${base}?fields=title,handle,variants&limit=250` + (pageInfo ? `&page_info=${pageInfo}` : '');
    const res = await fetch(url, { headers: { 'X-Shopify-Access-Token': process.env.SHOPIFY_ADMIN_TOKEN } });
    if (!res.ok) throw new Error(`Shopify ${res.status}`);
    all = all.concat((await res.json()).products || []);
    const next = (res.headers.get('link') || '').match(/<([^>]+)>;\s*rel="next"/);
    const m = next && next[1].match(/page_info=([^&]+)/);
    if (!m) break;
    pageInfo = m[1];
  }
  return all;
}

exports.handler = async () => {
  try {
    const products = await fetchAllProducts();
    const report = await runCode('lowStock/Filter Low Stock & Build Report', { products, totalFetched: products.length });
    const r = await sendNode('lowStock/Send Report Email', report);
    console.log(`low-stock-report: ${report.totalLowStock} item(s) of ${products.length} products; email=${r.success}`);
  } catch (e) {
    console.error('low-stock-report failed:', e.message);
  }
  return { statusCode: 200 };
};
