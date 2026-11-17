const prisma = require('../../db');
const { success, error } = require('../../utils/apiResponse');
const { slugify } = require('../../utils/formatters');

const str = v => (typeof v === 'string' ? v.trim() : '');
const bool = v => v === true || v === 'true';

// Finds a free slug for a brand/category (adds -2, -3 … when taken).
async function freeSlug(model, base, ignoreId) {
  const root = slugify(base) || 'item';
  let slug = root;
  for (let n = 2; ; n++) {
    const hit = await prisma[model].findUnique({ where: { slug } });
    if (!hit || hit.id === ignoreId) return slug;
    slug = `${root}-${n}`;
  }
}

// ── Brands ───────────────────────────────────────────────────────────────────
async function listBrands(req, res) {
  const brands = await prisma.brand.findMany({
    orderBy: { name: 'asc' },
    include: { _count: { select: { products: true } } },
  });
  return success(res, { brands });
}

async function createBrand(req, res) {
  const name = str(req.body.name);
  if (!name) return error(res, 'Brand name is required.', 400);
  const brand = await prisma.brand.create({
    data: {
      name,
      slug:        await freeSlug('brand', name),
      logoUrl:     str(req.body.logoUrl),
      websiteUrl:  str(req.body.websiteUrl),
      description: str(req.body.description),
      isFeatured:  bool(req.body.isFeatured),
    },
  });
  return success(res, brand, 201);
}

async function updateBrand(req, res) {
  const id = parseInt(req.params.id);
  const existing = await prisma.brand.findUnique({ where: { id } });
  if (!existing) return error(res, 'Brand not found.', 404);

  const data = {};
  if (req.body.name !== undefined) {
    const name = str(req.body.name);
    if (!name) return error(res, 'Brand name is required.', 400);
    data.name = name;
  }
  if (req.body.logoUrl     !== undefined) data.logoUrl     = str(req.body.logoUrl);
  if (req.body.websiteUrl  !== undefined) data.websiteUrl  = str(req.body.websiteUrl);
  if (req.body.description !== undefined) data.description = str(req.body.description);
  if (req.body.isFeatured  !== undefined) data.isFeatured  = bool(req.body.isFeatured);
  if (req.body.isActive    !== undefined) data.isActive    = bool(req.body.isActive);

  return success(res, await prisma.brand.update({ where: { id }, data }));
}

// Deleting a brand keeps its products — they just lose the brand (onDelete: SetNull).
async function deleteBrand(req, res) {
  const id = parseInt(req.params.id);
  const existing = await prisma.brand.findUnique({ where: { id } });
  if (!existing) return error(res, 'Brand not found.', 404);
  await prisma.brand.delete({ where: { id } });
  return success(res, { message: 'Brand deleted.' });
}

// ── Categories ───────────────────────────────────────────────────────────────
async function listCategories(req, res) {
  const categories = await prisma.category.findMany({
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    include: { _count: { select: { products: true } } },
  });
  return success(res, { categories: categories.map(c => ({ ...c, name: c.label })) });
}

async function createCategory(req, res) {
  const label = str(req.body.label || req.body.name);
  if (!label) return error(res, 'Category name is required.', 400);
  const slug = await freeSlug('category', label);
  const category = await prisma.category.create({
    data: {
      label,
      slug,
      frontendId:  slug,
      description: str(req.body.description),
      imageUrl:    str(req.body.imageUrl),
      sortOrder:   parseInt(req.body.sortOrder) || 0,
      isFeatured:  bool(req.body.isFeatured),
    },
  });
  return success(res, { ...category, name: category.label }, 201);
}

async function updateCategory(req, res) {
  const id = parseInt(req.params.id);
  const existing = await prisma.category.findUnique({ where: { id } });
  if (!existing) return error(res, 'Category not found.', 404);

  const data = {};
  const label = req.body.label !== undefined ? req.body.label : req.body.name;
  if (label !== undefined) {
    if (!str(label)) return error(res, 'Category name is required.', 400);
    data.label = str(label);
  }
  if (req.body.description !== undefined) data.description = str(req.body.description);
  if (req.body.imageUrl    !== undefined) data.imageUrl    = str(req.body.imageUrl);
  if (req.body.sortOrder   !== undefined) data.sortOrder   = parseInt(req.body.sortOrder) || 0;
  if (req.body.isFeatured  !== undefined) data.isFeatured  = bool(req.body.isFeatured);
  if (req.body.isActive    !== undefined) data.isActive    = bool(req.body.isActive);

  const category = await prisma.category.update({ where: { id }, data });
  return success(res, { ...category, name: category.label });
}

async function deleteCategory(req, res) {
  const id = parseInt(req.params.id);
  const existing = await prisma.category.findUnique({ where: { id } });
  if (!existing) return error(res, 'Category not found.', 404);
  await prisma.category.delete({ where: { id } });
  return success(res, { message: 'Category deleted.' });
}

module.exports = {
  listBrands, createBrand, updateBrand, deleteBrand,
  listCategories, createCategory, updateCategory, deleteCategory,
};
