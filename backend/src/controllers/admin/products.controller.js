const prisma = require('../../db');
const { success, error } = require('../../utils/apiResponse');
const { parsePaginationParams, buildPagination } = require('../../utils/pagination');
const { slugify } = require('../../utils/formatters');
const { updateProductRating, formatProduct, PRODUCT_INCLUDE } = require('../../services/product.service');

function parseOpts(options) {
  if (!options) return undefined;
  if (typeof options === 'string') {
    try { return JSON.parse(options); } catch { return []; }
  }
  return Array.isArray(options) ? options : [];
}

function coerce(body) {
  const {
    name, description = '', price, stock = 0, imageUrl = '',
    categoryId, brandId, priceType = 'usd', sortOrder = 0,
    isActive = true, isFeatured = false, isTrending = false,
    isNew = false, isOnSale = false, isBestSelling = false,
  } = body;

  const bool = v => v === true || v === 'true';

  return {
    name,
    description: description || '',
    price:        parseFloat(price) || 0,
    stock:        parseInt(stock)   || 0,
    imageUrl:     imageUrl || '',
    categoryId:   categoryId ? parseInt(categoryId) : null,
    brandId:      brandId   ? parseInt(brandId)     : null,
    priceType:    priceType || 'usd',
    sortOrder:    parseInt(sortOrder) || 0,
    isActive:     bool(isActive),
    isFeatured:   bool(isFeatured),
    isTrending:   bool(isTrending),
    isNew:        bool(isNew),
    isOnSale:     bool(isOnSale),
    isBestSelling:bool(isBestSelling),
  };
}

const MAX_IMAGES = 8;

// Accepts an array or a JSON string; returns a clean, de-duplicated list of URLs (max 8).
function parseImages(v) {
  if (v === undefined) return undefined;
  let arr = v;
  if (typeof v === 'string') { try { arr = JSON.parse(v); } catch { arr = []; } }
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.filter(u => typeof u === 'string' && u.trim()).map(u => u.trim()))].slice(0, MAX_IMAGES);
}

async function syncImages(tx, productId, images, name) {
  await tx.productImage.deleteMany({ where: { productId } });
  if (images.length) {
    await tx.productImage.createMany({
      data: images.map((url, i) => ({ productId, url, altText: name || '', sortOrder: i })),
    });
  }
}

// POST /api/admin/uploads/images — uploads up to 8 files, returns their URLs
async function uploadImages(req, res) {
  const files = req.files || [];
  if (!files.length) return error(res, 'No images received.', 400);
  const urls = [];
  const useCloud = !!process.env.CLOUDINARY_CLOUD_NAME;
  let cloudinary;
  if (useCloud) {
    cloudinary = require('cloudinary').v2;
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key:    process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
  }
  const proto = req.get('x-forwarded-proto') || req.protocol;
  for (const f of files) {
    if (useCloud) {
      const r = await cloudinary.uploader.upload(f.path, { folder: 'canna-express/products' });
      urls.push(r.secure_url);
    } else {
      urls.push(`${proto}://${req.get('host')}/uploads/${f.filename}`);
    }
  }
  return success(res, { urls });
}

function mapOpt(opt, idx, productId) {
  return {
    ...(productId !== undefined ? { productId } : {}),
    label:      opt.label || '',
    priceDelta: parseFloat(opt.priceModifier ?? opt.priceDelta ?? 0) || 0,
    stock:      parseInt(opt.stock) || 0,
    sortOrder:  parseInt(opt.sortOrder ?? idx) || 0,
  };
}

async function listProducts(req, res) {
  const { page, limit } = parsePaginationParams(req.query);
  const {
    category, brand, search,
    minPrice, maxPrice, inStock, rating,
    sort, featured, trending, isNew, onSale, bestSelling,
    priceType, isActive,
  } = req.query;

  const and = [];
  if (isActive !== undefined) and.push({ isActive: isActive === 'true' });
  if (category) and.push({ category: { OR: [{ slug: category }, { frontendId: category }] } });
  if (brand)     and.push({ brand: { slug: brand } });
  if (priceType) and.push({ priceType });
  if (search) {
    and.push({
      OR: [
        { name:  { contains: search, mode: 'insensitive' } },
        { brand: { name: { contains: search, mode: 'insensitive' } } },
      ],
    });
  }
  if (minPrice !== undefined || maxPrice !== undefined) {
    const pf = {};
    if (minPrice !== undefined) pf.gte = parseFloat(minPrice);
    if (maxPrice !== undefined) pf.lte = parseFloat(maxPrice);
    and.push({ price: pf });
  }
  if (inStock    === 'true') and.push({ stock: { gt: 0 } });
  if (rating)                and.push({ rating: { gte: parseFloat(rating) } });
  if (featured   === 'true') and.push({ isFeatured: true });
  if (trending   === 'true') and.push({ isTrending: true });
  if (isNew      === 'true') and.push({ isNew: true });
  if (onSale     === 'true') and.push({ isOnSale: true });
  if (bestSelling === 'true') and.push({ isBestSelling: true });

  const SORT_MAP = {
    price_asc:   [{ price: 'asc' }],
    price_desc:  [{ price: 'desc' }],
    name_asc:    [{ name: 'asc' }],
    name_desc:   [{ name: 'desc' }],
    rating_desc: [{ rating: 'desc' }],
    newest:      [{ createdAt: 'desc' }],
  };

  const where   = and.length ? { AND: and } : {};
  const orderBy = SORT_MAP[sort] ?? [{ sortOrder: 'asc' }];
  const skip    = (page - 1) * limit;

  const [total, products] = await Promise.all([
    prisma.product.count({ where }),
    prisma.product.findMany({
      where,
      orderBy,
      skip,
      take: limit,
      include: { ...PRODUCT_INCLUDE, _count: { select: { reviews: true } } },
    }),
  ]);

  return success(res, {
    products: products.map(p => ({ ...formatProduct(p), _count: p._count })),
    pagination: buildPagination(page, limit, total),
  });
}

async function getProductById(req, res) {
  const id = parseInt(req.params.id);
  const product = await prisma.product.findUnique({ where: { id }, include: PRODUCT_INCLUDE });
  if (!product) return error(res, 'Product not found.', 404);
  return success(res, { ...formatProduct(product), options: product.options || [] });
}

async function createProduct(req, res) {
  const data = coerce(req.body);
  const opts = parseOpts(req.body.options);

  if (!data.name) return error(res, 'name is required.', 400);

  const slug = req.body.slug || slugify(data.name);
  const existing = await prisma.product.findUnique({ where: { slug } });
  if (existing) return error(res, 'Slug already in use.', 409);

  if (!data.imageUrl && req.file) {
    if (process.env.CLOUDINARY_CLOUD_NAME) {
      const cloudinary = require('cloudinary').v2;
      cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key:    process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET,
      });
      const result = await cloudinary.uploader.upload(req.file.path, { folder: 'canna-express/products' });
      data.imageUrl = result.secure_url;
    } else {
      data.imageUrl = `/uploads/${req.file.filename}`;
    }
  }

  const images = parseImages(req.body.images) || [];
  if (images.length) data.imageUrl = images[0];
  else if (data.imageUrl) images.push(data.imageUrl);

  const product = await prisma.product.create({ data: { ...data, slug }, include: PRODUCT_INCLUDE });
  await syncImages(prisma, product.id, images, data.name);

  if (opts && opts.length > 0) {
    await prisma.productOption.createMany({
      data: opts.map((o, i) => mapOpt(o, i, product.id)),
    });
  }

  const full = await prisma.product.findUnique({ where: { id: product.id }, include: PRODUCT_INCLUDE });
  return success(res, { ...formatProduct(full), options: full.options || [] }, 201);
}

async function updateProduct(req, res) {
  const id = parseInt(req.params.id);
  const existing = await prisma.product.findUnique({ where: { id } });
  if (!existing) return error(res, 'Product not found.', 404);

  const opts = parseOpts(req.body.options);
  const raw  = coerce({ ...existing, ...req.body });
  const wantedSlug = req.body.slug || (req.body.name ? slugify(req.body.name) : null);
  if (wantedSlug && wantedSlug !== existing.slug) {
    let slug = wantedSlug;
    for (let n = 2; ; n++) {
      const hit = await prisma.product.findUnique({ where: { slug } });
      if (!hit || hit.id === id) break;
      slug = `${wantedSlug}-${n}`;
    }
    raw.slug = slug;
  }
  const images = parseImages(req.body.images);
  if (images !== undefined) raw.imageUrl = images[0] || '';

  await prisma.$transaction(async tx => {
    await tx.product.update({ where: { id }, data: raw });
    if (images !== undefined) await syncImages(tx, id, images, raw.name);

    if (opts !== undefined) {
      const keptIds = opts.filter(o => o.id).map(o => parseInt(o.id));
      await tx.productOption.deleteMany({ where: { productId: id, id: { notIn: keptIds } } });

      for (const [i, opt] of opts.entries()) {
        if (opt.id) {
          await tx.productOption.update({ where: { id: parseInt(opt.id) }, data: mapOpt(opt, i) });
        } else {
          await tx.productOption.create({ data: mapOpt(opt, i, id) });
        }
      }
    }
  });

  const updated = await prisma.product.findUnique({ where: { id }, include: PRODUCT_INCLUDE });
  return success(res, { ...formatProduct(updated), options: updated.options || [] });
}

async function removeProduct(req, res) {
  const id = parseInt(req.params.id);
  const existing = await prisma.product.findUnique({ where: { id } });
  if (!existing) return error(res, 'Product not found.', 404);

  // Past orders keep their own copy of name/price/image (OrderItem snapshot), so order
  // history stays intact; options, images, reviews and wishlist entries go with the product.
  await prisma.product.delete({ where: { id } });
  return success(res, { message: 'Product deleted.' });
}

// Deletes the sample products loaded by the seed script (they carry a frontendId;
// products created from the admin panel never do).
async function purgeDemo(req, res) {
  const r = await prisma.product.deleteMany({ where: { frontendId: { not: null } } });
  return success(res, { deleted: r.count });
}

async function patchStock(req, res) {
  const id = parseInt(req.params.id);
  const stock = parseInt(req.body.stock);

  if (isNaN(stock) || stock < 0) return error(res, 'stock must be a non-negative number.', 400);

  const existing = await prisma.product.findUnique({ where: { id } });
  if (!existing) return error(res, 'Product not found.', 404);

  const product = await prisma.product.update({ where: { id }, data: { stock }, include: PRODUCT_INCLUDE });
  return success(res, formatProduct(product));
}

module.exports = { uploadImages, listProducts, getProductById, createProduct, updateProduct, removeProduct, purgeDemo, patchStock };
