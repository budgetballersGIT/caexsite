// Imports product listings from a partner/supplier site, optionally signed in with the
// owner's own supplier account (session cookie, or a username + password on a normal login form).
//
// Product data is read, in order of preference, from: Shopify product JSON, schema.org JSON-LD,
// OpenGraph/meta tags, then the visible page (heading, price element, images).
// Only public internet addresses are ever contacted; credentials are used for the request
// and never stored or logged.
const axios = require('axios');
const dns   = require('dns');
const net   = require('net');
const http  = require('http');
const https = require('https');

const MAX_BYTES     = 3 * 1024 * 1024;
const MAX_IMG_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES    = 8;
const MAX_ITEMS     = 200;     // products collected in one crawl
const MAX_CATEGORIES = 30;
const MAX_PAGES     = 5;       // pagination pages followed per category
const CRAWL_MS      = 70000;   // total time budget for one crawl
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const sleep = ms => new Promise(r => setTimeout(r, ms));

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

// ── Session: the supplier login cookies, only ever sent to the supplier's own host ──
function cookieMapFrom(str) {
  const map = new Map();
  for (const part of String(str || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) map.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return map;
}

function createSession(startUrl, auth = {}) {
  const host = parseHttpUrl(startUrl).hostname;
  const raw = String(auth.cookie || '').trim().replace(/^cookie:\s*/i, '');
  if (/[\r\n]/.test(raw)) throw new Error('The cookie must be a single line.');
  return { host, cookies: cookieMapFrom(raw), authed: !!raw };
}

function absorbSetCookie(session, headers) {
  const list = headers && headers['set-cookie'];
  if (!session || !list) return;
  for (const line of [].concat(list)) {
    const first = String(line).split(';')[0];
    const i = first.indexOf('=');
    if (i <= 0) continue;
    const name = first.slice(0, i).trim();
    const value = first.slice(i + 1).trim();
    const expired = /max-age=0/i.test(line) || /expires=[^;]*1970/i.test(line);
    if (!value || expired) session.cookies.delete(name); else session.cookies.set(name, value);
  }
}

const cookieHeader = s => [...s.cookies].map(([k, v]) => `${k}=${v}`).join('; ');

// Low-level request: manual redirects (each target re-checked), cookie jar, size/time limits.
async function request(raw, { session, method = 'GET', form, accept, referer, binary = false } = {}) {
  let url = parseHttpUrl(raw);
  let verb = method;
  let body = form ? new URLSearchParams(form).toString() : undefined;
  for (let hop = 0; hop < 6; hop++) {
    const headers = { 'User-Agent': UA, Accept: accept || 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5', 'Accept-Language': 'en-US,en;q=0.9' };
    if (referer) headers.Referer = referer;
    if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (session && url.hostname === session.host && session.cookies.size) headers.Cookie = cookieHeader(session);

    let res;
    try {
      res = await axios.request({
        url: url.href, method: verb, data: body, headers,
        httpAgent, httpsAgent, maxRedirects: 0, timeout: 15000,
        maxContentLength: binary ? MAX_IMG_BYTES : MAX_BYTES,
        maxBodyLength: MAX_BYTES,
        responseType: binary ? 'arraybuffer' : 'text',
        transformResponse: binary ? undefined : [d => d],
        validateStatus: s => s < 400,
      });
    } catch (e) {
      if (e.response) {
        const st = e.response.status;
        if (st === 401 || st === 403) throw new Error(`The site refused access (${st}). Check your supplier login.`);
        throw new Error(`The site answered with an error (${st}).`);
      }
      if (e.code === 'ECONNABORTED') throw new Error('The site took too long to answer.');
      throw new Error(e.message === 'That address is not allowed.' ? e.message : 'Could not reach that site.');
    }
    absorbSetCookie(session, res.headers);
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      url = parseHttpUrl(new URL(res.headers.location, url).href);
      if (res.status !== 307 && res.status !== 308) { verb = 'GET'; body = undefined; }
      continue;
    }
    return { data: res.data, headers: res.headers, url };
  }
  throw new Error('Too many redirects.');
}

const fetchText = async (raw, session, accept) => {
  const r = await request(raw, { session, accept });
  return { text: String(r.data || ''), url: r.url };
};

// ── Small text helpers ───────────────────────────────────────────────────────
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };
function decode(s) {
  return String(s || '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, m => ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(+n); } catch { return ''; } })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch { return ''; } });
}
function htmlToText(html, max = 4000) {
  return decode(String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\s*br\s*\/?>|<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
    .slice(0, max);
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
function attr(tag, name) {
  const m = String(tag).match(new RegExp(`(?:^|[\\s"'])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '') : '';
}
const hasPasswordField = html => /<input\b[^>]*type=["']?password["']?/i.test(html);

// ── Product extractors ───────────────────────────────────────────────────────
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

// Last resort for custom-built (often login-only) catalogs: read what is visibly on the page.
const MONEY = /(?:USD|US\$|\$|€|£|CAD|EUR|GBP)\s?(\d[\d.,]*)|(\d[\d.,]*)\s?(?:USD|€|£|EUR|GBP)/i;
function fromVisible(html, base) {
  const h1 = (html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
  const name = htmlToText(h1 || metaContent(html, 'og:title')[0] || (html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '', 300);

  let price = toPrice(metaContent(html, 'product:price:amount')[0]);
  if (price === null) {
    const re = /<(?:span|div|p|strong|b|h\d|ins|bdi)\b[^>]*(?:class|id|itemprop)=["'][^"']*price[^"']*["'][^>]*>([\s\S]{0,300}?)<\/(?:span|div|p|strong|b|h\d|ins|bdi)>/gi;
    let m;
    while (price === null && (m = re.exec(html))) {
      const t = htmlToText(m[1], 200);
      const mm = t.match(MONEY) || t.match(/^\s*(\d[\d.,]*)\s*$/);
      if (mm) price = toPrice(mm[1] || mm[2]);
    }
  }
  if (price === null) {
    const body = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
    const mm = htmlToText(body, 20000).match(MONEY);
    if (mm) price = toPrice(mm[1] || mm[2]);
  }

  const imgs = [...metaContent(html, 'og:image')];
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html)) && imgs.length < 40) {
    const src = attr(m[0], 'data-zoom-image') || attr(m[0], 'data-large') || attr(m[0], 'data-src') || attr(m[0], 'data-lazy-src') || attr(m[0], 'src');
    if (!src || /^data:/i.test(src)) continue;
    const hay = `${src} ${attr(m[0], 'class')} ${attr(m[0], 'id')} ${attr(m[0], 'alt')}`.toLowerCase();
    if (/logo|icon|sprite|avatar|banner|flag|badge|payment|loader|spinner|placeholder|pixel/.test(hay)) continue;
    if (/product|upload|gallery|zoom|main|large|item|media|image|photo|\/p\//.test(hay)) imgs.push(src);
  }

  return {
    name, description: htmlToText(metaContent(html, 'og:description')[0] || metaContent(html, 'description')[0] || ''),
    price, currency: null, brand: '', sku: '', images: uniqImages(imgs, base), options: [], source: 'visible',
  };
}

async function tryShopify(url, session) {
  const m = url.pathname.match(/^(.*\/products\/[^/?#]+)/);
  if (!m) return null;
  try {
    const { text } = await fetchText(`${url.origin}${m[1]}.json`, session, 'application/json');
    const j = JSON.parse(text);
    if (j && j.product && j.product.title) return fromShopifyJson(j.product, url.href);
  } catch { /* not a Shopify store */ }
  return null;
}

// Page-level meta tags exist on every page (categories, home…), so they only count as a product
// when a price was found too. Shopify/JSON-LD data is explicit about being a product.
function looksLikeProduct(p) {
  if (!p || !p.name) return false;
  if (p.source === 'shopify' || p.source === 'json-ld') return p.price !== null || p.images.length > 0;
  return p.price !== null;
}

function parseProductHtml(html, base) {
  const ld = fromJsonLd(html, base);
  if (ld && looksLikeProduct(ld)) return ld;
  const meta = fromMeta(html, base);
  const vis  = fromVisible(html, base);
  if (looksLikeProduct(meta)) {
    if (meta.images.length <= 1 && vis.images.length > meta.images.length) meta.images = vis.images;
    return meta;
  }
  if (looksLikeProduct(vis)) return vis;
  return null;
}

// One product page → { name, description, price, currency, brand, sku, images[], options[], url }
async function extractProduct(rawUrl, session) {
  const url = parseHttpUrl(rawUrl);
  const shop = await tryShopify(url, session);
  if (shop) return { ...shop, url: url.href };

  const { text, url: finalUrl } = await fetchText(url.href, session);
  const found = parseProductHtml(text, finalUrl.href);
  if (found) return { ...found, url: finalUrl.href };
  const out = fromMeta(text, finalUrl.href);
  out.url = finalUrl.href;
  out.needsLogin = hasPasswordField(text);
  return out;
}

// ── Links: products, categories, next page ───────────────────────────────────
const PRODUCT_RE  = /\/(products?|item|items|pd|sku|detail|details|goods|listing)\/[^/]+|[?&](product_?id|pid|item_?id|sku)=/i;
const CATEGORY_RE = /\/(categor(?:y|ies)|collections?|catalog(?:ue)?|department|dept|shop|store|c|cat|browse)\/[^/]+/i;
const SKIP_RE     = /\/(login|logout|signin|sign-in|signup|register|cart|checkout|account|my-account|wishlist|contact|about|blog|news|faq|terms|privacy|cdn-cgi)(\/|$|\?)|\.(jpe?g|png|gif|webp|svg|css|js|pdf|zip|ico)(\?|$)/i;

function cleanLabel(html) {
  return htmlToText(html, 120).replace(/\s*\(\d+\)\s*$/, '').replace(/\s+/g, ' ').trim();
}

function collectLinks(html, base, hints = {}) {
  const baseUrl = new URL(base);
  const products = [];
  const categories = [];
  let next = null;

  const nextTag = html.match(/<link\b[^>]*rel=["']next["'][^>]*>/i);
  if (nextTag) next = absUrl(attr(nextTag[0], 'href'), base);

  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const href = attr(m[1], 'href');
    if (!href || href.startsWith('#') || /^(javascript|mailto|tel):/i.test(href)) continue;
    const a = absUrl(href, base);
    if (!a) continue;
    const u = new URL(a);
    if (u.hostname !== baseUrl.hostname) continue;
    u.hash = '';
    const text = cleanLabel(m[2]);

    if (!next && (/\bnext\b/i.test(attr(m[1], 'rel')) || /^(next|next page|›|»|>)$/i.test(text) || /next/i.test(attr(m[1], 'aria-label')))) {
      next = u.href;
      continue;
    }
    if (u.pathname === baseUrl.pathname && u.search === baseUrl.search) continue;
    if (SKIP_RE.test(u.pathname + u.search)) continue;

    const target = u.pathname + u.search;
    const isProduct = hints.product ? target.includes(hints.product) : PRODUCT_RE.test(target);
    const isCategory = !isProduct && (hints.category ? target.includes(hints.category) : CATEGORY_RE.test(target));
    // Keep query strings only when they identify the item or the page (?id=…, ?cat=…)
    if (!/[?&](product_?id|pid|item_?id|sku|id|cat|category)=/i.test(u.search)) u.search = '';

    if (isProduct) {
      if (!products.some(p => p.url === u.href)) products.push({ url: u.href, text });
    } else if (isCategory) {
      if (!categories.some(c => c.url === u.href)) categories.push({ url: u.href, text });
    }
  }
  return { products, categories, next };
}

function pageHeading(html) {
  const h1 = (html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
  return cleanLabel(h1 || metaContent(html, 'og:title')[0] || '') || null;
}

// Walks a category (and its "next page" links) and collects its product links.
async function gatherCategory(url, name, state, depth) {
  const visitedPages = new Set();
  let pageUrl = url;
  for (let i = 0; i < MAX_PAGES && pageUrl && !visitedPages.has(pageUrl); i++) {
    if (Date.now() > state.deadline || state.items.length >= MAX_ITEMS) return;
    visitedPages.add(pageUrl);
    let page;
    try { page = await fetchText(pageUrl, state.session); } catch (e) { if (i === 0) state.errors.push(e.message); return; }
    const links = collectLinks(page.text, page.url.href, state.hints);
    const label = name || pageHeading(page.text);

    for (const p of links.products) {
      if (state.items.length >= MAX_ITEMS) break;
      if (!state.seen.has(p.url)) { state.seen.add(p.url); state.items.push({ url: p.url, category: label }); }
    }
    // A category with no products of its own may be a parent of sub-categories
    if (!links.products.length && depth < 2) {
      for (const c of links.categories.slice(0, MAX_CATEGORIES)) {
        if (state.visitedCats.has(c.url) || state.visitedCats.size >= MAX_CATEGORIES) continue;
        state.visitedCats.add(c.url);
        await gatherCategory(c.url, c.text || null, state, depth + 1);
        await sleep(250);
      }
    }
    pageUrl = links.next;
    if (pageUrl) await sleep(250);
  }
}

// ── Optional username + password sign-in on a normal HTML login form ────────
async function loginWithForm(session, { loginUrl, username, password }, startUrl) {
  const origin = new URL(startUrl).origin;
  const candidates = [loginUrl, `${origin}/login`, `${origin}/account/login`, `${origin}/users/sign_in`, `${origin}/signin`, `${origin}/my-account`, startUrl].filter(Boolean);

  for (const cand of candidates) {
    let page;
    try { page = await fetchText(cand, session); } catch { continue; }
    const forms = page.text.match(/<form\b[\s\S]*?<\/form>/gi) || [];
    const form = forms.find(f => hasPasswordField(f));
    if (!form) continue;

    const open = form.match(/<form\b[^>]*>/i)[0];
    const action = absUrl(attr(open, 'action') || page.url.href, page.url.href);
    const method = (attr(open, 'method') || 'post').toUpperCase();
    const fields = {};
    let userField = null;
    for (const tag of form.match(/<input\b[^>]*>/gi) || []) {
      const name = attr(tag, 'name');
      const type = (attr(tag, 'type') || 'text').toLowerCase();
      if (!name || ['submit', 'button', 'image', 'reset', 'file', 'checkbox', 'radio'].includes(type)) continue;
      if (type === 'password') { fields[name] = password; continue; }
      if (type === 'hidden') { fields[name] = attr(tag, 'value'); continue; }
      if (!userField && ['text', 'email', 'tel'].includes(type)) { userField = name; fields[name] = username; continue; }
      fields[name] = attr(tag, 'value');
    }
    if (!userField) continue;

    let result;
    if (method === 'GET') {
      const u = new URL(action); Object.entries(fields).forEach(([k, v]) => u.searchParams.set(k, v));
      result = await request(u.href, { session, referer: page.url.href });
    } else {
      result = await request(action, { session, method: 'POST', form: fields, referer: page.url.href });
    }
    const after = String(result.data || '');
    if (hasPasswordField(after)) {
      throw new Error(/invalid|incorrect|wrong|failed|not recognized|try again/i.test(htmlToText(after, 5000))
        ? 'The supplier site rejected that username or password.'
        : 'Could not sign in with a username and password (the site may use a special login). Paste a session cookie instead.');
    }
    session.authed = true;
    return true;
  }
  throw new Error('Could not find a login form. Paste a session cookie instead.');
}

async function openSession(startUrl, auth = {}) {
  const session = createSession(startUrl, auth);
  if (!session.authed && auth.username && auth.password) {
    await loginWithForm(session, { loginUrl: auth.loginUrl, username: String(auth.username), password: String(auth.password) }, startUrl);
  }
  return session;
}

// ── Public: what does this link hold? ────────────────────────────────────────
//  → { type: 'product', product } | { type: 'list', items: [{url, category}], categories: [{name, count}] }
async function preview(rawUrl, auth = {}, hints = {}) {
  const url = parseHttpUrl(rawUrl);
  const session = await openSession(url.href, auth);

  const isCatalogUrl = CATEGORY_RE.test(url.pathname) && !PRODUCT_RE.test(url.pathname + url.search);

  if (!isCatalogUrl) {
    const shop = await tryShopify(url, session);
    if (shop && looksLikeProduct(shop)) return { type: 'product', product: { ...shop, url: url.href } };
  }

  // Shopify collection: the store publishes every product as JSON
  if (/\/collections\//.test(url.pathname)) {
    try {
      const base = url.pathname.replace(/\/$/, '');
      const { text } = await fetchText(`${url.origin}${base}/products.json?limit=${MAX_ITEMS}`, session, 'application/json');
      const j = JSON.parse(text);
      if (j && Array.isArray(j.products) && j.products.length) {
        const label = base.split('/').pop().replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        const items = j.products.slice(0, MAX_ITEMS).map(p => ({ url: `${url.origin}/products/${p.handle}`, category: label }));
        return { type: 'list', items, categories: [{ name: label, count: items.length }] };
      }
    } catch { /* fall through to crawling */ }
  }

  const first = await fetchText(url.href, session);
  const links = collectLinks(first.text, first.url.href, hints);

  if (!isCatalogUrl && links.products.length < 3) {
    const prod = parseProductHtml(first.text, first.url.href);
    if (prod && (prod.source === 'json-ld' || links.products.length === 0)) {
      return { type: 'product', product: { ...prod, url: first.url.href } };
    }
  }

  if (!links.products.length && !links.categories.length) {
    if (hasPasswordField(first.text) && !session.authed) {
      throw new Error('That page asks you to sign in. Add your supplier login (a session cookie works best) and try again.');
    }
    if (hasPasswordField(first.text)) {
      throw new Error('The supplier site still shows its login page — your login may have expired. Sign in again and paste a fresh cookie.');
    }
    throw new Error('No products or categories were found on that page. Open "Advanced" and tell me what product links look like.');
  }

  const state = { session, hints, items: [], seen: new Set(), visitedCats: new Set(), deadline: Date.now() + CRAWL_MS, errors: [] };
  if (links.products.length) {
    // The link itself is a category / product list — read it (and its further pages)
    await gatherCategory(first.url.href, null, state, 1);
  } else {
    for (const c of links.categories.slice(0, MAX_CATEGORIES)) {
      if (Date.now() > state.deadline || state.items.length >= MAX_ITEMS) break;
      if (state.visitedCats.has(c.url)) continue;
      state.visitedCats.add(c.url);
      await gatherCategory(c.url, c.text || null, state, 1);
      await sleep(250);
    }
  }

  if (!state.items.length) {
    throw new Error(state.errors[0] || 'Categories were found but no products inside them. Open "Advanced" and tell me what product links look like.');
  }
  const counts = new Map();
  for (const it of state.items) { const k = it.category || 'Uncategorised'; counts.set(k, (counts.get(k) || 0) + 1); }
  return {
    type: 'list',
    items: state.items,
    categories: [...counts].map(([name, count]) => ({ name, count })),
    truncated: state.items.length >= MAX_ITEMS || Date.now() > state.deadline,
  };
}

// Downloads an image (with the supplier login if needed) so it can be stored on our own account.
async function downloadImage(src, session, referer) {
  const r = await request(src, { session, binary: true, accept: 'image/*,*/*;q=0.5', referer });
  const type = String(r.headers['content-type'] || '').split(';')[0].toLowerCase();
  if (!type.startsWith('image/')) throw new Error('Not an image.');
  return Buffer.from(r.data);
}

module.exports = {
  preview, extractProduct, openSession, downloadImage, looksLikeProduct, isPrivateIp, MAX_IMAGES, MAX_ITEMS,
};
