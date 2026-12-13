const prisma = require('../../db');
const { success, error } = require('../../utils/apiResponse');
const { slugify } = require('../../utils/formatters');
const importer = require('../../services/importer.service');

const MAX_PER_CALL = 8;

// Copies an image onto our own Cloudinary account so the shop does not depend on the
// supplier's site. Without Cloudinary (or if it fails) the original link is kept.
async function rehost(url) {
  if (!process.env.CLOUDINARY_CLOUD_NAME) return { url, hosted: false };
  try {
    const cloudinary = require('cloudinary').v2;
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key:    process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
    const r = await cloudinary.uploader.upload(url, { folder: 'canna-express/products' });
    return { url: r.secure_url, hosted: true };
  } catch {
    return { url, hosted: false };
  }
}

async function freeSlug(base) {
  const root = slugify(base) || 'product';
  let slug = root;
  for (let n = 2; await prisma.product.findUnique({ where: { slug } }); n++) slug = `${root}-${n}`;
  return slug;
}

// POST /api/admin/import/preview   { url }
async function preview(req, res) {
  try {
    const out = await importer.preview(req.body.url);
    return success(res, out);
  } catch (e) {
    return error(res, e.message || 'Could not read that link.', 422);
  }
}

// POST /api/admin/import/run
//   { urls[], categoryId?, brandId?, markupPct?, stock?, publish? }
// Imports up to MAX_PER_CALL products and reports the result of each.
async function run(req, res) {
  const { categoryId, brandId } = req.body;
  const urls      = (Array.isArray(req.body.urls) ? req.body.urls : []).filter(u => typeof u === 'string').slice(0, MAX_PER_CALL);
  const markupPct = Math.max(0, parseFloat(req.body.markupPct) || 0);
  const stock     = Math.max(0, parseInt(req.body.stock) || 0);
  const publish   = req.body.publish === true || req.body.publish === 'true';
  if (!urls.length) return error(res, 'No links to import.', 400);

  const catId   = categoryId ? parseInt(categoryId) : null;
  const fixedBr = brandId ? parseInt(brandId) : null;

  const results = [];
  for (const url of urls) {
    try {
      const p = await importer.extractProduct(url);
      if (!importer.looksLikeProduct(p)) throw new Error('Not a product page.');

      const dupe = await prisma.product.findFirst({ where: { name: { equals: p.name, mode: 'insensitive' } }, select: { id: true } });
      if (dupe) { results.push({ url, ok: false, name: p.name, error: 'Already in your shop (same name).' }); continue; }

      // Brand: the one chosen in the form, else match/create from the supplier's brand name
      let brand = fixedBr;
      if (!brand && p.brand) {
        const existing = await prisma.brand.findFirst({ where: { name: { equals: p.brand, mode: 'insensitive' } } });
        if (existing) brand = existing.id;
        else {
          const baseSlug = slugify(p.brand) || 'brand';
          let slug = baseSlug;
          for (let n = 2; await prisma.brand.findUnique({ where: { slug } }); n++) slug = `${baseSlug}-${n}`;
          brand = (await prisma.brand.create({ data: { name: p.brand, slug } })).id;
        }
      }

      const images = [];
      let hotlinked = 0;
      for (const src of p.images) {
        const r = await rehost(src);
        images.push(r.url);
        if (!r.hosted) hotlinked++;
      }

      const basePrice = p.price ?? 0;
      const price = +(basePrice * (1 + markupPct / 100)).toFixed(2);

      const product = await prisma.product.create({
        data: {
          name:        p.name,
          slug:        await freeSlug(p.name),
          description: p.description || '',
          price,
          stock,
          imageUrl:    images[0] || '',
          categoryId:  catId,
          brandId:     brand,
          isActive:    publish,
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
            priceDelta: +(o.priceModifier * (1 + markupPct / 100)).toFixed(2),
            stock, sortOrder: i,
          })),
        });
      }
      results.push({
        url, ok: true, id: product.id, name: p.name, price,
        images: images.length, hotlinked,
        note: p.price === null ? 'No price found — set it by hand.' : (p.currency && p.currency !== 'USD' ? `Price is in ${p.currency}, not converted.` : undefined),
      });
    } catch (e) {
      results.push({ url, ok: false, error: e.message || 'Import failed.' });
    }
  }
  return success(res, { results, published: publish });
}

module.exports = { preview, run, MAX_PER_CALL };
