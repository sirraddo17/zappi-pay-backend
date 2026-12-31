// Airtime and data asked for by a partner app of ours (Oreh).
//
// Safety model:
//  - Only the owner can make a partner key (Admin → New features).
//  - A partner key can only CREATE a request and READ its status. It never
//    sees a balance, a name, a PIN or a price list, and it can't buy.
//  - The person opens the request in ZAPPI PAY, sees the normal Buy screen,
//    and pays from their OWN wallet with their PIN. Every normal rule
//    applies (limits, pauses, refunds): lib/purchase.js does the buying.
//  - A request is tied to its order in the same database transaction that
//    takes the money, so one request can never be paid twice.
//  - Results go to the partner's own address, signed (HMAC-SHA256 of the
//    raw body), and the partner can also ask for the status itself.

const crypto = require('crypto');
const prisma = require('./prisma');
const F = require('./features');

const APP_URL = (process.env.APP_URL || 'https://www.zappipay.com.ng').replace(/\/$/, '');
const EXPIRES_HOURS = 24; // time to fund the wallet first
const MAX_AMOUNT = 50000;
const NETWORKS = ['mtn', 'airtel', 'glo', 'etisalat'];
const sha = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');

class BuyRequestError extends Error {
  constructor(msg, status = 400, code) { super(msg); this.status = status; this.code = code; }
}

// Signing secret is derived (never stored): server secret + per-partner salt.
function signingSecret(p) {
  const base = process.env.CONNECT_SECRET || process.env.JWT_SECRET || 'dev';
  return `whsec_${crypto.createHmac('sha256', base).update(`buy-partner:${p.id}:${p.secretSalt}`).digest('base64url')}`;
}
const sign = (p, body) => crypto.createHmac('sha256', signingSecret(p)).update(body).digest('hex');

function httpsUrl(u) {
  try {
    const url = new URL(String(u || '').trim());
    if (url.username || url.password) return null;
    if (url.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return null;
    return url;
  } catch { return null; }
}

// --- Partners (owner only) ---

const publicPartner = (p) => ({ id: p.id, name: p.name, siteUrl: p.siteUrl, callbackUrl: p.callbackUrl, keyHint: p.keyHint, lastUsedAt: p.lastUsedAt, createdAt: p.createdAt });

async function createPartner({ name, siteUrl, callbackUrl } = {}) {
  const n = String(name || '').trim().slice(0, 40);
  if (n.length < 2) throw new BuyRequestError('Give the app a name, e.g. Oreh.');
  const site = httpsUrl(siteUrl);
  const cb = httpsUrl(callbackUrl);
  if (!site) throw new BuyRequestError('The app’s web address must start with https://');
  if (!cb) throw new BuyRequestError('The results address must start with https://');
  if ((await prisma.buyPartner.count({ where: { revokedAt: null } })) >= 5) throw new BuyRequestError('You can connect up to 5 apps. Remove one first.');
  const key = `zpb_live_${crypto.randomBytes(24).toString('base64url')}`;
  const p = await prisma.buyPartner.create({ data: { name: n, siteUrl: site.origin, callbackUrl: cb.toString().slice(0, 500), keyHash: sha(key), keyHint: key.slice(-4), secretSalt: crypto.randomBytes(16).toString('hex') } });
  // Shown once: only the hash is kept.
  return { partner: publicPartner(p), apiKey: key, signingSecret: signingSecret(p) };
}

async function listPartners() {
  return (await prisma.buyPartner.findMany({ where: { revokedAt: null }, orderBy: { createdAt: 'desc' } })).map(publicPartner);
}

async function revokePartner(id) {
  const r = await prisma.buyPartner.updateMany({ where: { id: String(id), revokedAt: null }, data: { revokedAt: new Date() } });
  if (!r.count) throw new BuyRequestError('App not found.', 404);
  await prisma.buyRequest.updateMany({ where: { partnerId: String(id), status: 'OPEN' }, data: { status: 'CANCELLED', doneAt: new Date() } });
}

async function partnerFromKey(header) {
  const h = String(header || '');
  const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!/^zpb_live_[A-Za-z0-9_-]{20,}$/.test(key)) return null;
  const p = await prisma.buyPartner.findUnique({ where: { keyHash: sha(key) } });
  if (!p || p.revokedAt) return null;
  prisma.buyPartner.update({ where: { id: p.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  return p;
}

// --- Requests ---

const phoneOf = (x) => { const d = String(x || '').replace(/\D/g, '').replace(/^234(?=\d{10}$)/, '0'); return /^0[789][01]\d{8}$/.test(d) ? d : null; };

async function create(partner, body = {}) {
  if (!(await F.anyOn('buyRequests'))) throw new BuyRequestError('Buying from another app isn’t available yet.', 503, 'OFF');
  const externalRef = String(body.reference || '').trim();
  if (!/^[A-Za-z0-9._:-]{8,80}$/.test(externalRef)) throw new BuyRequestError('reference is required (8–80 letters, numbers, . _ : -).');
  const old = await prisma.buyRequest.findUnique({ where: { partnerId_externalRef: { partnerId: partner.id, externalRef } } });
  if (old) return { request: await view(old), duplicate: true };

  const service = String(body.service || '').toUpperCase();
  if (!['AIRTIME', 'DATA'].includes(service)) throw new BuyRequestError('service must be AIRTIME or DATA.');
  const phone = phoneOf(body.phone);
  if (!phone) throw new BuyRequestError('Enter a Nigerian phone number with 11 digits.', 400, 'BAD_PHONE');
  const network = body.network ? String(body.network).toLowerCase().replace('9mobile', 'etisalat') : null;
  if (network && !NETWORKS.includes(network)) throw new BuyRequestError('That network is not known.');
  let amount = null;
  if (service === 'AIRTIME') {
    amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount < 50 || amount > MAX_AMOUNT) throw new BuyRequestError(`Airtime is between ₦50 and ₦${MAX_AMOUNT.toLocaleString('en-NG')}.`, 400, 'BAD_AMOUNT');
  }
  // People are only ever sent back to the partner's own website.
  const back = body.returnUrl ? httpsUrl(body.returnUrl) : null;
  if (body.returnUrl && (!back || back.origin !== partner.siteUrl)) throw new BuyRequestError('returnUrl must be on the app’s own website.');
  const r = await prisma.buyRequest.create({
    data: { partnerId: partner.id, externalRef, service, network, phone, amount, status: 'OPEN', returnUrl: back ? back.toString().slice(0, 500) : partner.siteUrl, expiresAt: new Date(Date.now() + EXPIRES_HOURS * 3600 * 1000) },
  });
  return { request: await view(r) };
}

const isLate = (r) => r.status === 'OPEN' && new Date(r.expiresAt) < new Date();
const ORDER_STATE = { SUCCESS: 'DONE', FAILED: 'FAILED', REFUNDED: 'FAILED' };

// What the partner may know: the state, what was bought and its face value.
// Never who paid, their balance or what we charged.
async function view(r) {
  const o = r.orderId ? await prisma.order.findUnique({ where: { id: r.orderId } }) : null;
  const status = o ? ORDER_STATE[o.status] || 'PROCESSING' : isLate(r) ? 'EXPIRED' : r.status;
  return {
    id: r.id, reference: r.externalRef, service: r.service, status, network: r.network, amount: o ? Number(o.costAmount || r.amount || 0) : r.amount === null || r.amount === undefined ? null : Number(r.amount),
    plan: o?.variationCode || null, isTest: Boolean(o?.isTest), approveUrl: `${APP_URL}/from-app/${r.id}`, expiresAt: r.expiresAt, createdAt: r.createdAt,
  };
}

async function getForPartner(partner, idOrRef) {
  const r = await prisma.buyRequest.findFirst({ where: { partnerId: partner.id, OR: [{ id: String(idOrRef) }, { externalRef: String(idOrRef) }] } });
  if (!r) throw new BuyRequestError('Request not found.', 404);
  return view(r);
}

// The person who opened the link. Once somebody paid, only they can see it.
async function find(customerId, id) {
  const r = await prisma.buyRequest.findUnique({ where: { id: String(id) } });
  if (!r || (r.customerId && r.customerId !== customerId)) throw new BuyRequestError('This request was not found, or somebody already paid for it.', 404);
  return r;
}

async function getForCustomer(customerId, id) {
  await F.requireOn('buyRequests', customerId);
  const r = await find(customerId, id);
  const p = await prisma.buyPartner.findUnique({ where: { id: r.partnerId } });
  const v = await view(r);
  return { id: r.id, app: p?.name || 'App', service: r.service, network: r.network, phone: r.phone, amount: v.amount, status: v.status, orderId: r.orderId || null, returnUrl: r.returnUrl };
}

async function cancel(customerId, id) {
  const r = await find(customerId, id);
  const out = await prisma.buyRequest.updateMany({ where: { id: r.id, status: 'OPEN' }, data: { status: 'CANCELLED', doneAt: new Date() } });
  if (!out.count) throw new BuyRequestError('This request was already handled.', 409);
  tell({ ...r, status: 'CANCELLED' }).catch(() => {});
  return { returnUrl: r.returnUrl };
}

// Before the PIN: the purchase must be exactly what was asked for.
async function check(customerId, id, input = {}) {
  await F.requireOn('buyRequests', customerId);
  const r = await find(customerId, id);
  if (isLate(r)) throw new BuyRequestError('This request has expired. Start again in the app.', 409, 'EXPIRED');
  if (r.status !== 'OPEN') throw new BuyRequestError('This request was already handled.', 409, 'REQUEST_USED');
  const p = await prisma.buyPartner.findUnique({ where: { id: r.partnerId } });
  if (!p || p.revokedAt) throw new BuyRequestError('That app was disconnected.', 409);
  if (String(input.service) !== r.service || phoneOf(input.billersCode) !== r.phone || phoneOf(input.phone) !== r.phone) throw new BuyRequestError('These details are not the ones that were asked for. Start again in the app.', 409, 'NOT_THE_SAME');
  if (r.service === 'AIRTIME' && Number(input.amount) !== Number(r.amount)) throw new BuyRequestError('The amount is not the one that was asked for. Start again in the app.', 409, 'NOT_THE_SAME');
  return r.id;
}

// Inside the transaction that takes the money (lib/purchase.js). If the
// request was used a moment ago, this throws and nothing is taken.
async function take(tx, id, order) {
  const r = await tx.buyRequest.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'ORDERED', orderId: order.id, customerId: order.customerId } });
  if (r.count !== 1) throw Object.assign(new Error('request used'), { code: 'REQUEST_USED' });
}

// Called when an order reaches its final state, also minutes later.
async function settled(order) {
  const r = await prisma.buyRequest.findFirst({ where: { orderId: order.id } });
  if (!r) return;
  await prisma.buyRequest.updateMany({ where: { id: r.id }, data: { doneAt: new Date() } });
  await tell(r);
}

// Tell the partner (best effort, 3 tries; it also asks by itself).
async function tell(r) {
  const p = await prisma.buyPartner.findUnique({ where: { id: r.partnerId } });
  if (!p || p.revokedAt) return;
  const body = JSON.stringify({ event: 'buy_request.updated', sentAt: new Date().toISOString(), data: await view(r) });
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(p.callbackUrl, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'X-ZappiPay-Signature': sign(p, body), 'X-ZappiPay-Event': 'buy_request.updated' }, body, signal: AbortSignal.timeout(8000) });
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((ok) => setTimeout(ok, 2000 * (i + 1)));
  }
}

module.exports = { BuyRequestError, createPartner, listPartners, revokePartner, partnerFromKey, create, getForPartner, getForCustomer, cancel, check, take, settled, sign, signingSecret, MAX_AMOUNT };
