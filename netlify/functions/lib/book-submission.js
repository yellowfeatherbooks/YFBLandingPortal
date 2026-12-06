// lib/book-submission.js
// Replaces the n8n "Book Submission Flow" (N8N_SUBMIT_BOOK_URL).
//
//   1. Look for an existing Shopify product with the same title → if found, reply
//      { status: 'failed', message: 'Title already registered in the system' }.
//   2. Create the product (Print Books, tags = author, publisher, genre,
//      submittedby:<email>, ...shopifyTags; vendor = publisher).
//   3. Set the first variant's price / compare-at / barcode / inventory tracking.
//   4. Set inventory to 0 at the store location.
//   5. Email the submitter and the store team (same HTML as n8n).
//   → { status: 'success', success: true, message, shopifyId, book, author }
//
// Differences from n8n (intentional):
//   • salePrice is used when supplied (n8n always used MRP × 0.85).
//   • A duplicate title no longer rewrites the existing product's tags/vendor.
//   • The Google Sheet "List of Submissions" log is dropped (Supabase has the record).
//
// Env: SHOPIFY_DOMAIN, SHOPIFY_ADMIN_TOKEN, SHOPIFY_LOCATION_ID (default 106012180784)

const { sendNode } = require('./notify');

const SHOPIFY_DOMAIN = process.env.SHOPIFY_DOMAIN || 'zgqk4e-1m.myshopify.com';
const API_VERSION    = '2024-01';
const LOCATION_ID    = process.env.SHOPIFY_LOCATION_ID || '106012180784';
const BASE           = `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}`;

async function shopify(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'X-Shopify-Access-Token': process.env.SHOPIFY_ADMIN_TOKEN, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(`Shopify ${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  return data;
}

/**
 * submitBookToShopify(payload) — payload is what the callers used to POST to n8n:
 * { email, name, book, author, publisher, genre, shopifyTags, description, mrp,
 *   salePrice?, barcode, phone, cover? }
 */
async function submitBookToShopify(p) {
  if (!process.env.SHOPIFY_ADMIN_TOKEN) {
    return { success: false, status: 'failed', error: 'SHOPIFY_ADMIN_TOKEN not configured' };
  }
  try {
    // 1 — duplicate check (exact title match, like the n8n Shopify "getAll" node)
    const existing = await shopify(`/products.json?title=${encodeURIComponent(p.book)}&limit=1&fields=id,title`);
    if (existing.products && existing.products.length) {
      return { status: 'failed', message: 'Title already registered in the system', error: 'This title is already registered in our catalogue.' };
    }

    // 2 — create
    const tags = [p.author, p.publisher, p.genre, p.email ? 'submittedby:' + p.email : '', ...(p.shopifyTags || [])]
      .filter(t => t).join(', ');
    const { product } = await shopify('/products.json', {
      method: 'POST',
      body: { product: { title: p.book, body_html: p.description || '', product_type: 'Print Books', vendor: p.publisher, tags } },
    });
    const variant = product.variants && product.variants[0];

    // 3 — variant pricing / barcode / tracking
    const mrp   = Number(p.mrp);
    const price = p.salePrice ? Number(p.salePrice) : mrp * 0.85;
    if (variant) {
      await shopify(`/variants/${variant.id}.json`, {
        method: 'PUT',
        body: { variant: { id: variant.id, price: price.toFixed(2), compare_at_price: mrp, inventory_management: 'shopify', barcode: p.barcode } },
      });
      // 4 — inventory 0 at the store location
      await shopify('/inventory_levels/set.json', {
        method: 'POST',
        body: { location_id: Number(LOCATION_ID), inventory_item_id: variant.inventory_item_id, available: 0 },
      }).catch(e => console.error('book-submission: inventory set failed:', e.message));
    }

    // 5 — emails (same templates as n8n)
    const nodes = { Webhook: { body: p }, 'Create Shopify Product': product };
    await sendNode('bookSubmission/Send Email to Submitter', { body: p }, nodes);
    await sendNode('bookSubmission/Send Email to Store', { body: p }, nodes);

    return {
      status: 'success',
      success: true,
      message: 'Title is successfully submitted!',
      shopifyId: String(product.id),
      book: p.book,
      author: p.author,
    };
  } catch (e) {
    console.error('book-submission failed:', e.message);
    return { success: false, status: 'failed', error: e.message };
  }
}

module.exports = { submitBookToShopify };
