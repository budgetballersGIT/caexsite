const prisma = require('../../db');
const { success, error } = require('../../utils/apiResponse');
const { slugify } = require('../../utils/formatters');
const importer = require('../../services/importer.service');

const MAX_PER_CALL = 6;

// Only the fields the importer needs, as plain strings (nothing is stored or logged).
function readAuth(body) {
  const a = body && typeof body.auth === 'object' && body.auth ? body.auth : {};
  const s = v => (typeof v === 'string' ? v.trim() : '');
  return { cookie: s(a.cookie), username: s(a.username), password: typeof a.password === 'string' ? a.password : '', loginUrl: s(a.loginUrl) };
}
function readHints(body) {
  const h = body && typeof body.hints === 'object' && body.hints ? body.hints : {};
  const s = v => (typeof v === 'string' ? v.trim().slice(0, 80) : '');
  return { product: s(h.product) || undefined, category: s(h.category) || undefined };
}

// Copies an image onto our own Cloudinary account, downloading it ourselves first so the
// supplier login is used and the shop never depends on the supplier's site.
// Without Cloudinary (or if it fails) the original link is kept.
async function rehost(src, session, referer) {
  if (!process.env.CLOUDINARY_CLOUD_NAME) return { url: src, hosted: false };
  try {
    const buf = await importer.downloadImage(src, session, referer);
    const cloudinary = require('cloudinary').v2;
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key:    process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
    const r = await new Promise((resolve, reject) => {
      cloudinary.uploader.upload_stream({ folder: 'canna-express/products' }, (err, out) => (err ? reject(err) : resolve(out))).end(buf);
    });
    return { url: r.secure_url, hosted: true };
  } catch {
    return { url: src, hosted: false };
  }
}

async function freeSlug(base) {
  const root = slugify(base) || 'product';
  let slug = root;
  for (let n = 2; await prisma.product.findUnique({ where: { slug } }); n++) slug = `${root}-${n}`;
  return slug;
}

async function findOrCreateCategory(label) {
  const clean = String(label || '').trim().slice(0, 80);
  if (!clean) return null;
  const existing = await prisma.category.findFirst({ where: { label: { equals: clean, mode: 'insensitive' } } });
  if (existing) return existing.id;
  const base = slugify(clean) || 'category';
  let slug = base;
  for (let n = 2; await prisma.category.findFirst({ where: { OR: [{ slug }, { frontendId: slug }] } }); n++) slug = `${base}-${n}`;
  return (await prisma.category.create({ data: { label: clean, slug, frontendId: slug } })).id;
}

async function findOrCreateBrand(name) {
  const clean = String(name || '').trim().slice(0, 80);
  if (!clean) return null;
  const existing = await prisma.brand.findFirst({ where: { name: { equals: clean, mode: 'insensitive' } } });
  if (existing) return existing.id;
  const base = slugify(clean) || 'brand';
  let slug = base;
  for (let n = 2; await prisma.brand.findUnique({ where: { slug } }); n++) slug = `${base}-${n}`;
  return (await prisma.brand.create({ data: { name: clean, slug } })).id;
}

// POST /api/admin/import/preview   { url, auth?, hints? }
async function preview(req, res) {
  try {
    const out = await importer.preview(req.body.url, readAuth(req.body), readHints(req.body));
    return success(res, out);
  } catch (e) {
    return error(res, e.message || 'Could not read that link.', 422);
  }
}

// POST /api/admin/import/run
//   { items: [{url, category?}] | urls[], auth?, categoryId? | categoryId:'__supplier__',
//     brandId?, markupPct?, stock?, publish? }
// Imports up to MAX_PER_CALL products and reports the result of each.
async function run(req, res) {
  const raw = Array.isArray(req.body.items) ? req.body.items
    : (Array.isArray(req.body.urls) ? req.body.urls.map(u => ({ url: u })) : []);
  const items = raw
    .filter(i => i && typeof i.url === 'string')
    .map(i => ({ url: i.url, category: typeof i.category === 'string' ? i.category : null }))
    .slice(0, MAX_PER_CALL);
  if (!items.length) return error(res, 'No links to import.', 400);

  const markupPct = Math.max(0, parseFloat(req.body.markupPct) || 0);
  const stock     = Math.max(0, parseInt(req.body.stock) || 0);
  const publish   = req.body.publish === true || req.body.publish === 'true';
  const useSupplierCats = req.body.categoryId === '__supplier__';
  const fixedCat  = !useSupplierCats && req.body.categoryId ? parseInt(req.body.categoryId) : null;
  const fixedBr   = req.body.brandId ? parseInt(req.body.brandId) : null;

  let session;
  try { session = await importer.openSession(items[0].url, readAuth(req.body)); }
  catch (e) { return error(res, e.message || 'Could not sign in to the supplier site.', 422); }

  const results = [];
  for (const it of items) {
    try {
      const p = await importer.extractProduct(it.url, session);
      if (!importer.looksLikeProduct(p)) {
        throw new Error(p.needsLogin ? 'The supplier site asked for a login — your cookie may have expired.' : 'Could not find a name and price on that page.');
      }

      const dupe = await prisma.product.findFirst({ where: { name: { equals: p.name, mode: 'insensitive' } }, select: { id: true } });
      if (dupe) { results.push({ url: it.url, ok: false, name: p.name, error: 'Already in your shop (same name).' }); continue; }

      const brand = fixedBr || await findOrCreateBrand(p.brand);
      const category = useSupplierCats ? await findOrCreateCategory(it.category) : fixedCat;

      const images = [];
      let hotlinked = 0;
      for (const src of p.images) {
        const r = await rehost(src, session, p.url);
        images.push(r.url);
        if (!r.hosted) hotlinked++;
      }

      const price = +((p.price ?? 0) * (1 + markupPct / 100)).toFixed(2);
      const product = await prisma.product.create({
        data: {
          name: p.name, slug: await freeSlug(p.name), description: p.description || '',
          price, stock, imageUrl: images[0] || '', categoryId: category, brandId: brand, isActive: publish,
        },
      });
      if (images.length) {
        await prisma.productImage.createMany({
          data: images.map((u, i) => ({ productId: product.id, url: u, altText: p.name, sortOrder: i })),
        });
      }
      if (p.options.length) {
        await prisma.productOption.createMany({
          data: p.options.map((o, i) => ({
            productId: product.id, label: o.label,
            priceDelta: +(o.priceModifier * (1 + markupPct / 100)).toFixed(2), stock, sortOrder: i,
          })),
        });
      }
      const notes = [];
      if (p.price === null) notes.push('No price found — set it by hand.');
      if (p.currency && p.currency !== 'USD') notes.push(`Price is in ${p.currency}, not converted.`);
      if (hotlinked) notes.push(`${hotlinked} image(s) could not be copied and still point at the supplier.`);
      results.push({ url: it.url, ok: true, id: product.id, name: p.name, price, images: images.length, hotlinked, note: notes.join(' ') || undefined });
    } catch (e) {
      results.push({ url: it.url, ok: false, error: e.message || 'Import failed.' });
    }
  }
  return success(res, { results, published: publish });
}

module.exports = { preview, run, MAX_PER_CALL };
