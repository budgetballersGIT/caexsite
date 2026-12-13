const { Router } = require('express');
const { requireAuth, requireAdmin, requireSuperAdmin } = require('../middlewares/auth');
const { uploadProductImage, uploadProductImages } = require('../middlewares/upload');
const wrap = require('../utils/asyncHandler');

const dashboardCtrl    = require('../controllers/admin/dashboard.controller');
const usersCtrl        = require('../controllers/admin/users.controller');
const ordersCtrl       = require('../controllers/admin/orders.controller');
const productsCtrl     = require('../controllers/admin/products.controller');
const depositsCtrl     = require('../controllers/admin/deposits.controller');
const transactionsCtrl = require('../controllers/admin/transactions.controller');
const supportCtrl      = require('../controllers/admin/support.controller');
const reviewsCtrl      = require('../controllers/admin/reviews.controller');
const contentCtrl      = require('../controllers/admin/content.controller');
const analyticsCtrl    = require('../controllers/admin/analytics.controller');
const settingsCtrl     = require('../controllers/admin/settings.controller');
const catalogCtrl      = require('../controllers/admin/catalog.controller');
const importCtrl       = require('../controllers/admin/import.controller');
const utxoCtrl        = require('../controllers/admin/utxo.controller');
const superadminCtrl   = require('../controllers/admin/superadmin.controller');

const router = Router();

router.use(requireAuth, requireAdmin);

// ─── Dashboard ────────────────────────────────────────────────────────────────
router.get('/dashboard', wrap(dashboardCtrl.getDashboard));

// ─── Users ───────────────────────────────────────────────────────────────────
router.get('/users',                     wrap(usersCtrl.listUsers));
router.post('/users',                    wrap(usersCtrl.createUser));
router.get('/users/:id',                 wrap(usersCtrl.getUserById));
router.put('/users/:id',                 wrap(usersCtrl.updateUser));
router.patch('/users/:id/ban',           wrap(usersCtrl.banUser));
router.patch('/users/:id/password',      wrap(usersCtrl.resetPassword));
router.post('/users/:id/wallet/adjust',  wrap(usersCtrl.adjustWallet));

// ─── Orders ──────────────────────────────────────────────────────────────────
router.get('/orders',                wrap(ordersCtrl.listOrders));
router.get('/orders/:id',            wrap(ordersCtrl.getOrder));
router.patch('/orders/:id/status',   wrap(ordersCtrl.updateOrderStatus));
router.patch('/orders/:id/tracking', wrap(ordersCtrl.updateOrderTracking));

// ─── Products ────────────────────────────────────────────────────────────────
router.post('/uploads/images',        uploadProductImages, wrap(productsCtrl.uploadImages));
router.get('/products',              wrap(productsCtrl.listProducts));
router.post('/products',             uploadProductImage, wrap(productsCtrl.createProduct));
router.get('/products/:id',          wrap(productsCtrl.getProductById));
router.put('/products/:id',          wrap(productsCtrl.updateProduct));
router.delete('/products/demo',      wrap(productsCtrl.purgeDemo));
router.delete('/products/:id',       wrap(productsCtrl.removeProduct));
router.patch('/products/:id/stock',  wrap(productsCtrl.patchStock));

// ─── Import products from a partner site by URL ──────────────────────────────
router.post('/import/preview', wrap(importCtrl.preview));
router.post('/import/run',     wrap(importCtrl.run));

// ─── Deposits ────────────────────────────────────────────────────────────────
router.get('/deposits',                wrap(depositsCtrl.listDeposits));
router.post('/deposits/cleanup',       wrap(depositsCtrl.cleanup));
router.get('/deposits/:id/usd-value',  wrap(depositsCtrl.getUsdValue));
router.get('/deposits/:id/onchain',    wrap(depositsCtrl.getOnchainBalance));
router.patch('/deposits/:id/confirm',  wrap(depositsCtrl.confirmDeposit));
router.patch('/deposits/:id/expire',   wrap(depositsCtrl.expireDeposit));

// ─── Transactions ─────────────────────────────────────────────────────────────
router.get('/transactions', wrap(transactionsCtrl.listTransactions));

// ─── Support ─────────────────────────────────────────────────────────────────
router.get('/support/stats',                      wrap(supportCtrl.getStats));
router.get('/support',                            wrap(supportCtrl.listTickets));
router.get('/support/tickets',                    wrap(supportCtrl.listTickets));
router.get('/support/tickets/:id',                wrap(supportCtrl.getTicket));
router.get('/support/:id',                        wrap(supportCtrl.getTicket));
router.post('/support/tickets/:id/messages',      wrap(supportCtrl.createMessage));
router.post('/support/:id/messages',              wrap(supportCtrl.createMessage));
router.patch('/support/tickets/:id/status',       wrap(supportCtrl.updateTicketStatus));
router.patch('/support/:id/status',               wrap(supportCtrl.updateTicketStatus));
router.patch('/support/tickets/:id/assign',       wrap(supportCtrl.assignTicket));
router.patch('/support/:id/assign',               wrap(supportCtrl.assignTicket));
router.patch('/support/tickets/:id/priority',     wrap(supportCtrl.updatePriority));
router.patch('/support/:id/priority',             wrap(supportCtrl.updatePriority));

// ─── Reviews ─────────────────────────────────────────────────────────────────
router.get('/reviews',                wrap(reviewsCtrl.listReviews));
router.patch('/reviews/:id/approve',  wrap(reviewsCtrl.approveReview));
router.delete('/reviews/:id',         wrap(reviewsCtrl.deleteReview));

// ─── Content: News ───────────────────────────────────────────────────────────
router.get('/news',        wrap(contentCtrl.listNews));
router.post('/news',       wrap(contentCtrl.createNews));
router.put('/news/:id',    wrap(contentCtrl.updateNews));
router.delete('/news/:id', wrap(contentCtrl.deleteNews));

// ─── Content: FAQ — /faq/reorder must come before /faq/:id ──────────────────
router.get('/faq',           wrap(contentCtrl.listFaq));
router.post('/faq',          wrap(contentCtrl.createFaq));
router.put('/faq/reorder',   wrap(contentCtrl.reorderFaq));
router.put('/faq/:id',       wrap(contentCtrl.updateFaq));
router.delete('/faq/:id',    wrap(contentCtrl.deleteFaq));

// ─── Content: Giveaways ──────────────────────────────────────────────────────
router.get('/giveaways',               wrap(contentCtrl.listGiveaways));
router.post('/giveaways',              wrap(contentCtrl.createGiveaway));
router.put('/giveaways/:id',           wrap(contentCtrl.updateGiveaway));
router.delete('/giveaways/:id',        wrap(contentCtrl.deleteGiveaway));
router.get('/giveaways/:id/entries',   wrap(contentCtrl.getGiveawayEntries));

// ─── Sweeps & diagnostics ─────────────────────────────────────────────────────
// The commission is taken when a deposit is credited, so the admin sweep only
// collects the customer-credited share — no commission on the admin side.
router.post('/eth/sweep',                    wrap(superadminCtrl.sweepShopEth));
router.post('/utxo/sweep/:currency',         wrap(superadminCtrl.sweepShopUtxo));
router.get('/sweep/pending',                 wrap(superadminCtrl.getShopPending));
router.get('/sweep/logs',                    wrap(superadminCtrl.listSweepLogs));
router.get('/utxo/verify-address/:id',       wrap(utxoCtrl.verifyAddress));

// ─── Super admin — deposit commissions / reserve fund (see requireSuperAdmin) ─
router.get('/superadmin/settings',                  requireSuperAdmin, wrap(superadminCtrl.getCommissionSettings));
router.put('/superadmin/settings',                  requireSuperAdmin, wrap(superadminCtrl.updateCommissionSettings));
router.get('/superadmin/sweep-logs',                requireSuperAdmin, wrap(superadminCtrl.listSweepLogs));
router.get('/superadmin/pending',                   requireSuperAdmin, wrap(superadminCtrl.getReservePending));
router.post('/superadmin/eth/sweep',                requireSuperAdmin, wrap(superadminCtrl.sweepReserveEth));
router.post('/superadmin/utxo/sweep/:currency',     requireSuperAdmin, wrap(superadminCtrl.sweepReserveUtxo));

// ─── Analytics ───────────────────────────────────────────────────────────────
router.get('/analytics', wrap(analyticsCtrl.getAnalytics));

// ─── Catalog lookups (for product form dropdowns) ─────────────────────────────
router.get('/categories',        wrap(catalogCtrl.listCategories));
router.post('/categories',       wrap(catalogCtrl.createCategory));
router.put('/categories/:id',    wrap(catalogCtrl.updateCategory));
router.delete('/categories/:id', wrap(catalogCtrl.deleteCategory));
router.get('/brands',            wrap(catalogCtrl.listBrands));
router.post('/brands',           wrap(catalogCtrl.createBrand));
router.put('/brands/:id',        wrap(catalogCtrl.updateBrand));
router.delete('/brands/:id',     wrap(catalogCtrl.deleteBrand));

// ─── Settings ────────────────────────────────────────────────────────────────
router.get('/settings',                    wrap(settingsCtrl.getAllSettings));
router.put('/settings',                    wrap(settingsCtrl.updateSettings));
router.get('/system-status',               wrap(settingsCtrl.getSystemStatus));
router.put('/system-status/:id',           wrap(settingsCtrl.updateSystemStatus));
router.get('/system-status/incidents',     wrap(settingsCtrl.listIncidents));
router.post('/system-status/incidents',    wrap(settingsCtrl.createIncident));
router.put('/system-status/incidents/:id', wrap(settingsCtrl.updateIncident));
router.delete('/system-status/incidents/:id', wrap(settingsCtrl.deleteIncident));

module.exports = router;
