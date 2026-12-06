const crypto         = require('crypto');
const SUPABASE_URL    = process.env.SUPABASE_URL;
const SUPABASE_KEY    = process.env.SUPABASE_KEY;
const SUPABASE_SVC_KEY = process.env.SUPABASE_SERVICE_KEY || SUPABASE_KEY;
const OPENAI_KEY      = (process.env.OPENAI_API_KEY || '').trim();
const EMBED_MODEL     = 'text-embedding-3-small';
const SHOPIFY_DOMAIN  = process.env.SHOPIFY_DOMAIN || 'zgqk4e-1m.myshopify.com';
const SHOPIFY_TOKEN   = process.env.SHOPIFY_ADMIN_TOKEN;
const API_VERSION     = '2025-04';
const GQL_URL         = `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}/graphql.json`;
const GQL_HEADERS     = { 'X-Shopify-Access-Token': SHOPIFY_TOKEN, 'Content-Type': 'application/json' };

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

async function shopifyGql(query, variables = {}) {
  const res = await fetch(GQL_URL, {
    method: 'POST', headers: GQL_HEADERS,
    body: JSON.stringify({ query, variables })
  });
  return res.json();
}

// Enable inventory tracking + set stock via REST (more reliable than GQL)
async function setupInventory(shopifyProductId, quantity = 1) {
  try {
    // 1 — Get variant (inventory_item_id is numeric in REST response)
    const varRes = await fetch(
      `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}/products/${shopifyProductId}/variants.json`,
      { headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN } }
    );
    const varData = await varRes.json();
    const variant = varData?.variants?.[0];
    if (!variant) { console.warn('setupInventory: no variant found'); return; }
    const inventoryItemId = variant.inventory_item_id;
    console.log('inventoryItemId:', inventoryItemId);

    // 2 — Enable tracking via REST
    await fetch(
      `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}/inventory_items/${inventoryItemId}.json`,
      {
        method: 'PUT',
        headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ inventory_item: { id: inventoryItemId, tracked: true } })
      }
    );

    // 3 — Get first location ID
    const locRes = await fetch(
      `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}/locations.json?limit=1`,
      { headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN } }
    );
    const locData = await locRes.json();
    const locationId = locData?.locations?.[0]?.id;
    if (!locationId) { console.warn('setupInventory: no location found'); return; }

    // 4 — Set quantity
    const setRes = await fetch(
      `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}/inventory_levels/set.json`,
      {
        method: 'POST',
        headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ location_id: locationId, inventory_item_id: inventoryItemId, available: quantity })
      }
    );
    const setData = await setRes.json();
    console.log('Inventory set result:', JSON.stringify(setData?.inventory_level || setData));
  } catch (e) {
    console.warn('setupInventory error:', e.message);
  }
}

// Uncheck tax on the first variant via REST
async function setupVariantDefaults(shopifyProductId) {
  try {
    const varRes  = await fetch(
      `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}/products/${shopifyProductId}/variants.json`,
      { headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN } }
    );
    const varData  = await varRes.json();
    const variantId = varData?.variants?.[0]?.id;
    if (!variantId) { console.warn('setupVariantDefaults: no variant found'); return; }
    const taxRes  = await fetch(
      `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}/variants/${variantId}.json`,
      {
        method:  'PUT',
        headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN, 'Content-Type': 'application/json' },
        body:    JSON.stringify({ variant: { id: variantId, taxable: false, requires_shipping: true } })
      }
    );
    const taxData = await taxRes.json();
    console.log('Tax disabled, taxable now:', taxData?.variant?.taxable);
  } catch (e) {
    console.warn('setupVariantDefaults error:', e.message);
  }
}

// Attach the cover image directly via REST — the product-creation step receives
// `cover` too, but doesn't reliably attach it (confirmed: a book published through
// this form ended up with zero Shopify images despite a cover being uploaded). This
// mirrors admin-attach-cover.js's already-proven path instead of relying on product creation for it.
// Shopify's REST image.attachment wants RAW base64 — strip any "data:...;base64," prefix.
async function attachCoverImage(shopifyProductId, cover) {
  if (!cover) return;
  try {
    const b64 = cover.includes(',') ? cover.split(',').pop() : cover;
    const res = await fetch(
      `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}/products/${shopifyProductId}/images.json`,
      { method: 'POST', headers: { 'X-Shopify-Access-Token': SHOPIFY_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: { attachment: b64 } }) }
    );
    if (!res.ok) console.warn('attachCoverImage failed:', res.status, (await res.text()).slice(0, 300));
  } catch (e) {
    console.warn('attachCoverImage error (non-fatal):', e.message);
  }
}

// Map genre label → Shopify collection handle (matches landing page genre grid)
const GENRE_HANDLE_MAP = {
  'romance':              'romance',
  'malayalam fiction':    'malayalam-fiction',
  'novels':               'novels',
  'novel':                'novels',
  'crime & thrillers':    'crime-thrillers',
  'crime and thrillers':  'crime-thrillers',
  'crime':                'crime-thrillers',
  'thriller':             'crime-thrillers',
  'thrillers':            'crime-thrillers',
  'young adult':          'young-adult',
  'period drama':         'period-drama',
  'classics':             'classics',
  'award winners':        'award-winners',
  'award winning':        'award-winners',
  'world literature':     'world-literature',
  "children's books":     'childrens-books',
  'childrens books':      'childrens-books',
  'children':             'childrens-books',
  'memories':             'memories',
  'memories & nostalgia': 'memories',
  'travel':               'travel',
  'self help':            'self-help',
  'self-help':            'self-help',
  'poetry':               'poetry',
  'stories':              'stories',
  'best sellers':         'best-sellers',
  'trending':             'trending',
};

// Find a Shopify collection GID by its handle
async function getCollectionGidByHandle(handle) {
  try {
    const data = await shopifyGql(`{
      collectionByHandle(handle: ${JSON.stringify(handle)}) { id }
    }`);
    return data?.data?.collectionByHandle?.id || null;
  } catch { return null; }
}

// Add a product to the collection matching its genre label
async function addProductToGenreCollection(productGid, genre) {
  try {
    const handle = GENRE_HANDLE_MAP[genre.toLowerCase().trim()];
    if (!handle) {
      console.log(`addProductToGenreCollection: no handle mapping for genre "${genre}" — skipping`);
      return;
    }
    const collectionGid = await getCollectionGidByHandle(handle);
    if (!collectionGid) {
      console.warn(`addProductToGenreCollection: collection "${handle}" not found in Shopify`);
      return;
    }
    const res = await shopifyGql(`
      mutation collectionAddProducts($id: ID!, $productIds: [ID!]!) {
        collectionAddProducts(id: $id, productIds: $productIds) {
          collection { id title }
          userErrors { field message }
        }
      }`, { id: collectionGid, productIds: [productGid] });
    const errors = res?.data?.collectionAddProducts?.userErrors || [];
    if (errors.length) console.warn('collectionAddProducts errors:', JSON.stringify(errors));
    else console.log(`Product added to collection "${handle}" successfully`);
  } catch (e) {
    console.warn('addProductToGenreCollection failed (non-fatal):', e.message);
  }
}

// Shopify's standardized global taxonomy — same ID on every store, verified live
// against this store's existing correctly-categorized products (Storefront API
// `product(handle).category`). Hardcoded instead of a live taxonomy search: the
// search-by-name approach previously used here could silently return no match
// (no error, category just never gets set — same silent-failure shape as the
// cover-image bug, see feedback-add-book-cover-never-attached).
const PRINT_BOOKS_CATEGORY_GID = 'gid://shopify/TaxonomyCategory/me-1-3';
async function getPrintBooksCategoryGid() {
  return PRINT_BOOKS_CATEGORY_GID;
}

// Creating/updating a product does NOT publish it to any sales channel. The
// Storefront API (mobile app + website search) only returns products published
// to "Online Store" — confirmed missing for books added here (e.g. "Control Z"),
// which is why they existed in Shopify but were invisible in the app until
// manually added to the sales channel. Publish it ourselves right after creation.
async function publishToOnlineStore(productGid) {
  try {
    const pubRes = await shopifyGql(`{ publications(first: 10) { nodes { id name } } }`);
    const onlineStore = (pubRes?.data?.publications?.nodes || []).find(p => p.name === 'Online Store');
    if (!onlineStore) {
      console.warn('publishToOnlineStore: "Online Store" publication not found', JSON.stringify(pubRes));
      return;
    }
    const res = await shopifyGql(`
      mutation publishablePublish($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) {
          userErrors { field message }
        }
      }`, { id: productGid, input: [{ publicationId: onlineStore.id }] });
    const errors = res?.data?.publishablePublish?.userErrors || [];
    if (errors.length) console.warn('publishToOnlineStore userErrors:', JSON.stringify(errors));
  } catch (e) {
    console.warn('publishToOnlineStore error (non-fatal):', e.message);
  }
}

// After a book is confirmed and published to Shopify, feed its (now admin-reviewed)
// metadata into the global catalog (private.catalog_books) too — grows the shared
// catalog from in-house books, not just the scraped partner sites. Idempotent by
// normalized title (upsert_catalog_book RPC), so re-adding/editing never duplicates.
// Best-effort: never throws, never blocks/breaks the Shopify publish it rides on.
async function upsertGlobalCatalog({ title, author, publisher, genre, description, barcode, mrp }) {
  if (!SUPABASE_URL || !SUPABASE_SVC_KEY || !title) return;
  try {
    let embedding = null;
    if (OPENAI_KEY) {
      const embedInput = [title, author, description].filter(Boolean).join('. ').slice(0, 8000);
      const er = await fetch('https://api.openai.com/v1/embeddings', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OPENAI_KEY}` },
        body:    JSON.stringify({ model: EMBED_MODEL, input: embedInput })
      });
      if (er.ok) {
        const ed = await er.json();
        embedding = ed?.data?.[0]?.embedding || null;
      } else {
        console.warn('upsertGlobalCatalog: embedding request failed', er.status);
      }
    }

    const rpcRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/upsert_catalog_book`, {
      method:  'POST',
      headers: { apikey: SUPABASE_SVC_KEY, Authorization: `Bearer ${SUPABASE_SVC_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_title:       title,
        p_author:      author || null,
        p_isbn:        barcode || null,
        p_price:       mrp != null && mrp !== '' ? parseFloat(mrp) : null,
        p_publisher:   publisher || null,
        p_genre:       genre || null,
        p_description: description || null,
        p_embedding:   embedding,
      })
    });
    if (!rpcRes.ok) console.warn('upsertGlobalCatalog: rpc failed', rpcRes.status, (await rpcRes.text()).slice(0, 200));
  } catch (e) {
    console.warn('upsertGlobalCatalog error (non-fatal):', e.message);
  }
}

const { submitBookToShopify } = require('./lib/book-submission');

exports.handler = async function (event) {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: cors, body: '' };
  if (event.httpMethod !== 'POST')    return json({ success: false, error: 'Method Not Allowed' }, 405);

  const {
    adminEmail, adminKey,
    book, author, publisher, genre, shopifyTags,
    description, mrp, salePrice, barcode, phone, cover,
    initialStock, alreadyInCatalog,
    metafields   // { genreGids, bookCoverTypeGids, languageVersionGids, targetAudienceGids }
  } = JSON.parse(event.body || '{}');
  const stockQty = Math.max(1, parseInt(initialStock) || 1);

  if (!await verifyAdmin(adminEmail, adminKey)) {
    return json({ success: false, error: 'Unauthorized' }, 401);
  }

  if (!book || !author || !publisher || !genre || !mrp || !barcode) {
    return json({ success: false, error: 'All required fields must be filled' }, 400);
  }

  try {
    // Step 1 — Create product in Shopify (+ submitter / store emails)
    const data = await submitBookToShopify({
      email: adminEmail, name: 'Admin',
      book, author, publisher, genre,
      shopifyTags: shopifyTags || [],
      description, mrp, salePrice: salePrice || null,
      barcode, phone, cover
    });
    if (!data.success && data.status !== 'success') return json(data);

    const shopifyId = data.shopifyId || data.shopify_Id || null;

    // Step 2 — Set category + metafields + author on the product
    if (shopifyId && SHOPIFY_TOKEN) {
      const productGid = `gid://shopify/Product/${shopifyId}`;

      // 2a — Find Print Books category GID
      const categoryGid = await getPrintBooksCategoryGid();

      // 2b — Build metafields input (no `type` — definitions already exist in Shopify)
      const mfInput = [];
      const listVal = (gids) => JSON.stringify((gids || []).filter(Boolean));

      if (metafields?.genreGids?.length)
        mfInput.push({ namespace: 'shopify', key: 'genre',            value: listVal(metafields.genreGids) });
      if (metafields?.bookCoverTypeGids?.length)
        mfInput.push({ namespace: 'shopify', key: 'book-cover-type',  value: listVal(metafields.bookCoverTypeGids) });
      if (metafields?.languageVersionGids?.length)
        mfInput.push({ namespace: 'shopify', key: 'language-version', value: listVal(metafields.languageVersionGids) });
      if (metafields?.targetAudienceGids?.length)
        mfInput.push({ namespace: 'shopify', key: 'target-audience',  value: listVal(metafields.targetAudienceGids) });

      // Author is a plain text metafield
      if (author)
        mfInput.push({ namespace: 'custom', key: 'author', value: author });

      // 2c — Run productUpdate with category + metafields in one call
      const updateInput = { id: productGid };
      if (categoryGid) updateInput.category = categoryGid;
      if (mfInput.length) updateInput.metafields = mfInput;

      if (categoryGid || mfInput.length) {
        const updateRes = await shopifyGql(`
          mutation productUpdate($input: ProductInput!) {
            productUpdate(input: $input) {
              product { id category { name } }
              userErrors { field message }
            }
          }`, { input: updateInput });

        const errors = updateRes?.data?.productUpdate?.userErrors || [];
        if (errors.length) {
          console.warn('productUpdate warnings:', JSON.stringify(errors));
        }
      }

      // 2d — Enable inventory tracking and set stock (REST, uses numeric shopifyId)
      await setupInventory(shopifyId, stockQty);

      // 2e — Uncheck tax + requires_shipping on variant
      await setupVariantDefaults(shopifyId);

      // 2f — Add product to matching Shopify collection based on genre
      if (genre) await addProductToGenreCollection(productGid, genre);

      // 2g — Attach the cover image ourselves (see attachCoverImage for why)
      await attachCoverImage(shopifyId, cover);

      // 2h — Publish to Online Store so the app/site can actually find it
      await publishToOnlineStore(productGid);
    }

    // Step 3 — Save to Supabase as 'listed'
    let sbDebug = {};
    if (SUPABASE_URL && SUPABASE_KEY) {
      const sbRes = await fetch(`${SUPABASE_URL}/rest/v1/submissions`, {
        method: 'POST',
        headers: {
          'apikey':        SUPABASE_SVC_KEY,
          'Authorization': `Bearer ${SUPABASE_SVC_KEY}`,
          'Content-Type':  'application/json',
          'Prefer':        'return=minimal'
        },
        body: JSON.stringify({
          title: book, author, publisher, genre,
          mrp:            parseFloat(mrp),
          status:         'listed',
          submitted_date: new Date().toISOString(),
          submitted_by:   adminEmail,
          shopify_id:     shopifyId,
        })
      });
      const sbText = await sbRes.text();
      sbDebug = { status: sbRes.status, body: sbText || '(empty — success)' };
    }

    // Step 4 — Enrich the global catalog with this (now admin-confirmed) book too.
    // Skip the write when the admin flagged it as already present — the checkbox is
    // auto-set from a real catalog lookup (title match or, for scanned covers, the
    // extracted title), so trust it unless the admin explicitly unticked it.
    if (!alreadyInCatalog) {
      await upsertGlobalCatalog({ title: book, author, publisher, genre, description, barcode, mrp });
    }

    return json({ ...data, _sb: sbDebug });

  } catch (e) {
    console.error('admin-submit-book error:', e.message);
    return json({ success: false, error: 'Submission failed. Please try again.' }, 500);
  }
};
