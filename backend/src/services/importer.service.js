// Imports product listings from a partner/supplier site by URL.
//
// Reads, in order of preference: Shopify product JSON, schema.org JSON-LD "Product" data,
// then OpenGraph/meta tags. Only fetches public pages, never private network addresses.
const axios = require('axios');
const dns   = require('dns');
const net   = require('net');
const http  = require('http');
const https = require('https');

const MAX_BYTES   = 3 * 1024 * 1024;
const MAX_IMAGES  = 8;
const MAX_LIST    = 60;
const UA          = 'Mozilla/5.0 (compatible; ShopCatalogImporter/1.0)';

// ── Network safety: never talk to loopback / private / link-local addresses ──
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168);
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9')
      || v.startsWith('fea') || v.startsWith('feb')) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
  }
  return false;
}

// Checked at connection time, so a hostname that later re-points to a private IP is refused too.
function safeLookup(hostname, opts, cb) {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) {
      return cb(new Error('That address is not allowed.'));
    }
    if (opts && opts.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}
const httpAgent  = new http.Agent({ lookup: safeLookup });
const httpsAgent = new https.Agent({ lookup: safeLookup });

function parseHttpUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new Error('That is not a valid URL.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http(s) links are supported.');
  if (u.username || u.password) throw new Error('Links with a login in them are not supported.');
  if (net.isIP(u.hostname) && isPrivateIp(u.hostname)) throw new Error('That address is not allowed.');
  return u;
}

async function fetchText(raw, accept = 'text/html,application/json;q=0.9,*/*;q=0.5') {
  let url = parseHttpUrl(raw);
  for (let hop = 0; hop < 5; hop++) {
    let res;
    try {
      res = await axios.get(url.href, {
        httpAgent, httpsAgent,
        maxRedirects: 0,
        timeout: 15000,
        maxContentLength: MAX_BYTES,
        maxBodyLength: MAX_BYTES,
        responseType: 'text',
        transformResponse: [d => d],
        headers: { 'User-Agent': UA, Accept: accept },
        validateStatus: s => s < 400,
      });
    } catch (e) {
      if (e.response) throw new Error(`The site answered with an error (${e.response.status}).`);
      if (e.code === 'ECONNABORTED') throw new Error('The site took too long to answer.');
      throw new Error(e.message === 'That address is not allowed.' ? e.message : 'Could not reach that site.');
    }
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      url = parseHttpUrl(new URL(res.headers.location, url).href);
      continue;
    }
    return { text: String(res.data || ''), url };
  }
  throw new Error('Too many redirects.');
}

// ── Small text helpers ───────────────────────────────────────────────────────
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };
function decode(s) {
  return String(s || '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, m => ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(+n); } catch { return ''; } })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch { return ''; } });
}
function htmlToText(html) {
  return decode(String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\s*br\s*\/?>|<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
    .slice(0, 4000);
}
function absUrl(u, base) {
  try {
    const x = new URL(decode(String(u || '').trim()), base);
    return (x.protocol === 'http:' || x.protocol === 'https:') ? x.href : null;
  } catch { return null; }
}
function uniqImages(list, base) {
  const out = [];
  for (const u of list) {
    const a = absUrl(u, base);
    if (a && !out.includes(a)) out.push(a);
    if (out.length >= MAX_IMAGES) break;
  }
  return out;
}
function toPrice(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = parseFloat(String(v).replace(/[^0-9.,-]/g, '').replace(/,(?=\d{3}\b)/g, '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function metaContent(html, key) {
  const re = new RegExp(`<meta\\b[^>]*?(?:property|name)=["']${key}["'][^>]*?>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(html))) {
    const c = m[0].match(/content=["']([^"']*)["']/i);
    if (c) out.push(decode(c[1]));
  }
  return out;
}

// ── Extractors ───────────────────────────────────────────────────────────────
function fromShopifyJson(p, base) {
  const variants = Array.isArray(p.variants) ? p.variants : [];
  const prices   = variants.map(v => toPrice(v.price)).filter(n => n !== null);
  const min      = prices.length ? Math.min(...prices) : null;
  const options  = variants.length > 1
    ? variants.map(v => ({
        label: String(v.title || '').trim() || 'Option',
        priceModifier: +(((toPrice(v.price) ?? min) - (min ?? 0))).toFixed(2),
      })).filter(o => o.label.toLowerCase() !== 'default title')
    : [];
  return {
    name:        decode(p.title || ''),
    description: htmlToText(p.body_html),
    price:       min,
    currency:    null,
    brand:       decode(p.vendor || ''),
    sku:         (variants[0] && variants[0].sku) || '',
    images:      uniqImages([...(p.images || []).map(i => i.src), p.image && p.image.src].filter(Boolean), base),
    options,
    source:      'shopify',
  };
}

function* walkJsonLd(node) {
  if (Array.isArray(node)) { for (const n of node) yield* walkJsonLd(n); return; }
  if (node && typeof node === 'object') {
    yield node;
    if (node['@graph']) yield* walkJsonLd(node['@graph']);
  }
}
const isType = (n, t) => [].concat(n['@type'] || []).map(String).some(x => x.toLowerCase() === t);

function fromJsonLd(html, base) {
  const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    for (const node of walkJsonLd(data)) {
      if (!isType(node, 'product')) continue;
      const offers = [].concat(node.offers || []).flatMap(o => (o && o.offers ? [].concat(o.offers) : [o])).filter(Boolean);
      const prices = offers.map(o => toPrice(o.price ?? o.lowPrice)).filter(n => n !== null);
      const imgs   = [].concat(node.image || []).map(i => (typeof i === 'string' ? i : i && (i.url || i.contentUrl))).filter(Boolean);
      const brand  = node.brand && (typeof node.brand === 'string' ? node.brand : node.brand.name);
      return {
        name:        decode(node.name || ''),
        description: htmlToText(node.description),
        price:       prices.length ? Math.min(...prices) : null,
        currency:    (offers[0] && offers[0].priceCurrency) || null,
        brand:       decode(brand || ''),
        sku:         String(node.sku || ''),
        images:      uniqImages(imgs, base),
        options:     [],
        source:      'json-ld',
      };
    }
  }
  return null;
}

function fromMeta(html, base) {
  const title = (metaContent(html, 'og:title')[0]
    || (html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1]
    || (html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
  const price = toPrice(metaContent(html, 'product:price:amount')[0] ?? metaContent(html, 'og:price:amount')[0]);
  return {
    name:        htmlToText(title),
    description: htmlToText(metaContent(html, 'og:description')[0] || metaContent(html, 'description')[0] || ''),
    price,
    currency:    metaContent(html, 'product:price:currency')[0] || metaContent(html, 'og:price:currency')[0] || null,
    brand:       metaContent(html, 'product:brand')[0] || '',
    sku:         '',
    images:      uniqImages(metaContent(html, 'og:image'), base),
    options:     [],
    source:      'meta',
  };
}

async function tryShopify(url) {
  const m = url.pathname.match(/^(.*\/products\/[^/?#]+)/);
  if (!m) return null;
  try {
    const { text } = await fetchText(`${url.origin}${m[1]}.json`, 'application/json');
    const j = JSON.parse(text);
    if (j && j.product && j.product.title) return fromShopifyJson(j.product, url.href);
  } catch { /* not a Shopify store */ }
  return null;
}

// ── Public API ───────────────────────────────────────────────────────────────

// One product page → { name, description, price, currency, brand, sku, images[], options[] }
async function extractProduct(rawUrl) {
  const url = parseHttpUrl(rawUrl);
  const shop = await tryShopify(url);
  if (shop) return { ...shop, url: url.href };

  const { text, url: finalUrl } = await fetchText(url.href);
  const data = fromJsonLd(text, finalUrl.href) || fromMeta(text, finalUrl.href);
  return { ...data, url: finalUrl.href };
}

// Page-level meta tags exist on every page (categories, home…), so they only count as a
// product when a price was found too. Shopify/JSON-LD data is explicit about being a product.
function looksLikeProduct(p) {
  if (!p || !p.name) return false;
  if (p.source === 'meta') return p.price !== null;
  return p.price !== null || p.images.length > 0;
}

// A category/listing page → list of product page URLs
async function extractListing(rawUrl) {
  const url = parseHttpUrl(rawUrl);

  // Shopify collection: the store publishes every product as JSON
  if (/\/collections\//.test(url.pathname)) {
    try {
      const base = url.pathname.replace(/\/$/, '');
      const { text } = await fetchText(`${url.origin}${base}/products.json?limit=${MAX_LIST}`, 'application/json');
      const j = JSON.parse(text);
      if (j && Array.isArray(j.products) && j.products.length) {
        return j.products.slice(0, MAX_LIST).map(p => `${url.origin}/products/${p.handle}`);
      }
    } catch { /* fall through to link scraping */ }
  }

  const { text, url: finalUrl } = await fetchText(url.href);
  const found = [];
  const re = /<a\b[^>]*?href=["']([^"'#]+)["']/gi;
  let m;
  while ((m = re.exec(text))) {
    const a = absUrl(m[1], finalUrl.href);
    if (!a) continue;
    const u = new URL(a);
    if (u.hostname !== finalUrl.hostname) continue;
    if (u.pathname === finalUrl.pathname) continue;
    if (!/\/(products?|item|shop|p|store)\/[^/]+/i.test(u.pathname)) continue;
    if (/\.(jpg|jpeg|png|gif|webp|svg|css|js|pdf)$/i.test(u.pathname)) continue;
    u.search = '';
    if (!found.includes(u.href)) found.push(u.href);
    if (found.length >= MAX_LIST) break;
  }
  return found;
}

// Decides whether a link is one product or a listing, and returns what's needed for a preview.
async function preview(rawUrl) {
  const product = await extractProduct(rawUrl);
  if (looksLikeProduct(product)) return { type: 'product', product };

  const urls = await extractListing(rawUrl);
  if (urls.length) return { type: 'list', urls };
  throw new Error('No product or product list was found on that page.');
}

module.exports = { extractProduct, extractListing, preview, looksLikeProduct, isPrivateIp, MAX_IMAGES };
