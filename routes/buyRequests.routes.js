const express = require('express');
const prisma = require('../lib/prisma');
const { requireCustomerAuth, requireAdminAuth } = require('../lib/auth');
const B = require('../lib/buyRequests');
const F = require('../lib/features');

// Airtime and data asked for by a partner app such as Oreh (lib/buyRequests.js).
//   Partner side (server to server, Authorization: Bearer zpb_live_…):
//     POST /api/partner/buy-requests       create a request
//     GET  /api/partner/buy-requests/:id   status (id or your reference)
//     GET  /api/partner/ping
//   Customer side:  GET /api/buy-requests/:id, POST /api/buy-requests/:id/cancel
//   Paying is the normal POST /api/vtpass/purchase with { buyRequest: id }.
//   Owner side:     GET/POST /api/admin/buy-partners, DELETE /api/admin/buy-partners/:id
const router = express.Router();
const H = (fn, msg) => async (req, res) => {
  try { const out = await fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); } catch (error) {
    if (error instanceof B.BuyRequestError || error instanceof F.FeatureError) return res.status(error.status).json({ error: error.message, code: error.code });
    console.error(msg, error);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
  return undefined;
};

async function requirePartner(req, res, next) {
  try {
    const p = await B.partnerFromKey(req.headers.authorization);
    if (!p) return res.status(401).json({ error: 'Invalid or revoked API key.', code: 'BAD_KEY' });
    req.partner = p;
    return next();
  } catch (error) { console.error('partner auth failed:', error); return res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
}

router.get('/partner/ping', requirePartner, H(async (req) => ({ ok: true, app: req.partner.name, on: await F.anyOn('buyRequests') }), 'partner ping failed:'));
router.post('/partner/buy-requests', requirePartner, H(async (req, res) => { const out = await B.create(req.partner, req.body || {}); res.status(out.duplicate ? 200 : 201); return out; }, 'create buy request failed:'));
router.get('/partner/buy-requests/:id', requirePartner, H(async (req) => ({ request: await B.getForPartner(req.partner, req.params.id) }), 'get buy request failed:'));

router.get('/buy-requests/:id', requireCustomerAuth, H(async (req) => ({ request: await B.getForCustomer(req.customer.customerId, req.params.id) }), 'open buy request failed:'));
router.post('/buy-requests/:id/cancel', requireCustomerAuth, H(async (req) => B.cancel(req.customer.customerId, req.params.id), 'cancel buy request failed:'));

// The admin AI assistant can't make or remove keys.
const ownerOnly = (req, res, next) => (req.headers['x-admin-assistant'] ? res.status(403).json({ error: 'The AI assistant can’t connect or remove apps.' }) : next());
const audit = (req, action, details) => prisma.auditLog.create({ data: { actorAdminId: req.admin.adminId, action, details } }).catch(() => {});
router.get('/admin/buy-partners', requireAdminAuth, H(async () => ({ partners: await B.listPartners() }), 'list buy partners failed:'));
router.post('/admin/buy-partners', requireAdminAuth, ownerOnly, H(async (req, res) => {
  const out = await B.createPartner(req.body || {});
  await audit(req, 'BUY_PARTNER_ADD', { name: out.partner.name, siteUrl: out.partner.siteUrl });
  res.status(201);
  return out;
}, 'add buy partner failed:'));
router.delete('/admin/buy-partners/:id', requireAdminAuth, ownerOnly, H(async (req) => {
  await B.revokePartner(req.params.id);
  await audit(req, 'BUY_PARTNER_REMOVE', { id: req.params.id });
  return { partners: await B.listPartners() };
}, 'remove buy partner failed:'));

module.exports = router;
