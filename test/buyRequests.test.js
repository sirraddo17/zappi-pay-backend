// Airtime and data asked for by a partner app (Oreh): only what was asked,
// paid once, from the payer's own wallet, and a signed result. Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const Module = require('module');
const { makeDb, k } = require('./helpers/memdb');

const ROOT = path.resolve(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
const SETTINGS = { vtpassMode: 'live', cashbackSeparate: false, cashbackEnabled: false, loyaltyEnabled: false, referralEnabled: false, rewardSplitEnabled: false, rewardSplitShares: {}, minPurchaseAmount: '50', markupPercentByService: {}, discountPercentByService: {} };
let db; let reply; let on = true;
class FeatureError extends Error { constructor(m, s = 400, c) { super(m); this.status = s; this.code = c; } }
const fakes = {
  prisma: () => new Proxy({}, { get: (_, p) => db[p] }),
  vtpass: () => ({ getSettings: async () => SETTINGS, invalidateSettings: () => {}, vtpassRequest: async (m, p) => (p === '/pay' ? reply : { content: { variations: [{ variation_code: 'mtn-1gb', variation_amount: '800' }] } }) }),
  notify: () => ({ notify: () => {} }), adminAlert: () => ({ alertAdmins: async () => {} }),
  partnerHealth: () => ({ pauseFor: () => null, success: () => {}, failure: () => {}, nameOf: () => 'x' }),
  recovery: () => ({ orderInfo: () => ({ key: 'k', label: 'l' }), failed: () => {}, worked: () => {}, payloadCode: () => null, payloadReason: () => null }),
  deliveryPromise: () => ({ check: () => {} }), errorAlerts: () => ({ vtpassFailure: () => {} }), reminders: () => ({ afterPurchase: () => {} }), challenges: () => ({ checkAfterPurchase: () => {} }),
  referral: () => ({ maybePayReferralBonus: () => {} }), limits: () => ({ checkDailyLimit: async () => null }), family: () => ({ checkPurchase: async () => null }), circles: () => ({ owingLock: async () => null }),
  features: () => ({ isOnFor: () => true, anyOn: async () => on, FeatureError, requireOn: async () => { if (!on) throw new FeatureError('off', 503, 'OFF'); return SETTINGS; } }),
  maintenance: () => ({ pauseMessage: () => null }), planFixes: () => ({ get: async () => null }), shop: () => ({ payCommission: async () => 0 }), quietClock: () => ({ every: () => {} }),
  goLive: () => ({ partnerModes: async () => ({}) }), vtpassCodes: () => ({ customerText: () => '', alertIfAccount: () => {} }),
  auth: () => ({ requireAdminAuth: (q, r, n) => n(), requireCustomerAuth: (q, r, n) => n() }),
};
const orig = Module._load;
Module._load = function load(req, parent, ...rest) {
  const full = req.startsWith('.') ? path.resolve(path.dirname(parent.filename), req) : req;
  const rel = path.relative(path.join(ROOT, 'lib'), full).replace(/\.js$/, '');
  return fakes[rel] ? fakes[rel]() : orig.call(this, req, parent, ...rest);
};
const B = require('../lib/buyRequests');
const { performPurchase } = require('../lib/purchase');

const PHONE = '08031234567';
const OK = { code: '000', content: { transactions: { status: 'delivered' } } };
const BAD = { code: '016', content: { transactions: { status: 'failed' } } };
const WAIT = { code: '099', content: { transactions: { status: 'pending' } } };
const heard = [];
const oreh = http.createServer((q, r) => { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => { heard.push({ body: b, sig: q.headers['x-zappipay-signature'] }); r.end('ok'); }); });
let p; let key; let secret;
const about = (ref) => heard.filter((h) => JSON.parse(h.body).data.reference === ref);
const until = async (fn) => { for (let i = 0; i < 100; i += 1) { if (await fn()) return; await new Promise((o) => setTimeout(o, 20)); } throw new Error('never happened'); };
const ask = async (more = {}) => (await B.create(p, { reference: `oreh-${crypto.randomUUID()}`, service: 'AIRTIME', network: 'mtn', phone: PHONE, amount: 500, returnUrl: 'https://oreh.example/chat/1', ...more })).request;
const person = (wallet = '1000.00') => db.customer.create({ data: { name: 'A', phone: `080${Math.floor(Math.random() * 1e8)}`, walletBalance: wallet } });
const input = { service: 'AIRTIME', serviceID: 'mtn', billersCode: PHONE, phone: PHONE, amount: 500 };
const pay = (c, id, more = {}) => performPurchase(c.id, { ...input, ...more, buyRequestId: id });
const money = async (c) => k((await db.customer.findUnique({ where: { id: c.id } })).walletBalance);

test.before(async () => {
  db = makeDb();
  await new Promise((o) => oreh.listen(0, '127.0.0.1', o));
  const out = await B.createPartner({ name: 'Oreh', siteUrl: 'https://oreh.example/x', callbackUrl: `http://127.0.0.1:${oreh.address().port}/hook` });
  key = out.apiKey; secret = out.signingSecret; p = await B.partnerFromKey(`Bearer ${key}`);
});
test.after(() => oreh.close());

test('keys: only the hash is kept, wrong and removed keys are refused, addresses must be https', async () => {
  assert.ok(!JSON.stringify(db._tables.buyPartner).includes(key));
  assert.ok(!JSON.stringify(await B.listPartners()).includes(p.keyHash));
  assert.equal(await B.partnerFromKey('Bearer zpb_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaa'), null);
  assert.equal(await B.partnerFromKey(key), null);
  for (const bad of [{ name: 'X1', siteUrl: 'http://a.com', callbackUrl: 'https://a.com' }, { name: 'X1', siteUrl: 'https://a.com', callbackUrl: 'ftp://a' }, { name: 'X' }]) await assert.rejects(B.createPartner(bad));
  const other = await B.createPartner({ name: 'Other', siteUrl: 'https://b.com', callbackUrl: 'https://b.com/h' });
  await B.revokePartner(other.partner.id);
  assert.equal(await B.partnerFromKey(`Bearer ${other.apiKey}`), null);
});

test('requests: checked, repeated safely, nothing private inside, only back to the app itself', async () => {
  const ref = 'oreh-same-reference';
  const a = await B.create(p, { reference: ref, service: 'AIRTIME', phone: '+234 803 123 4567', amount: 200 });
  const b = await B.create(p, { reference: ref, service: 'AIRTIME', phone: PHONE, amount: 900 });
  assert.equal(b.duplicate, true); assert.equal(b.request.id, a.request.id); assert.equal(b.request.amount, 200);
  assert.ok(!JSON.stringify(a.request).includes('8031234567'));
  for (const bad of [{ amount: 20 }, { amount: 60000 }, { amount: 100.5 }, { phone: '0803' }, { phone: '01234567890' }, { service: 'CABLE' }, { network: 'x' }, { returnUrl: 'https://evil.example' }, { returnUrl: 'https://oreh.example.evil.com' }, { reference: 'a b' }]) await assert.rejects(ask(bad), JSON.stringify(bad));
  on = false; await assert.rejects(ask(), { code: 'OFF' }); on = true;
});

test('paid once: money, order and request go together; a second payment takes nothing', async () => {
  const c = await person(); const r = await ask(); reply = OK; heard.length = 0;
  await B.check(c.id, r.id, input);
  const x = await pay(c, r.id); const y = await pay(c, r.id); // the memory database has no real parallel transactions
  assert.deepEqual([x.status, y.status].sort(), [201, 409]);
  assert.equal(await money(c), 50000);
  assert.equal((await db.order.count({ where: { customerId: c.id } })), 1);
  assert.equal((await pay(c, r.id)).body.code, 'REQUEST_USED'); assert.equal(await money(c), 50000);
  await until(() => about(r.reference).length);
  assert.equal(about(r.reference)[0].sig, crypto.createHmac('sha256', secret).update(about(r.reference)[0].body).digest('hex'));
  const d = JSON.parse(about(r.reference)[0].body).data; assert.equal(d.status, 'DONE'); assert.equal(d.reference, r.reference); assert.equal(d.amount, 500);
  assert.ok(!about(r.reference)[0].body.includes(c.id) && !about(r.reference)[0].body.includes('wallet') && !about(r.reference)[0].body.includes(PHONE));
  assert.equal((await B.getForPartner(p, r.reference)).status, 'DONE');
  await assert.rejects(B.check(c.id, r.id, input), { code: 'REQUEST_USED' });
});

test('only what was asked: another number, amount or service is refused', async () => {
  const c = await person(); const r = await ask();
  for (const bad of [{ billersCode: '08039999999' }, { phone: '08039999999' }, { amount: 5000 }, { service: 'DATA' }]) await assert.rejects(B.check(c.id, r.id, { ...input, ...bad }), { code: 'NOT_THE_SAME' });
  await B.check(c.id, r.id, { ...input, billersCode: '+2348031234567' });
});

test('not enough money: the request stays open and can be paid after funding', async () => {
  const c = await person('100.00'); const r = await ask(); reply = OK;
  assert.equal((await pay(c, r.id)).status, 402); assert.equal((await B.getForPartner(p, r.id)).status, 'OPEN'); assert.equal(await money(c), 10000);
  await db.customer.update({ where: { id: c.id }, data: { walletBalance: '900.00' } });
  assert.equal((await pay(c, r.id)).status, 201); assert.equal(await money(c), 40000);
});

test('failed: refunded in full and Oreh hears that it failed', async () => {
  const c = await person(); const r = await ask(); reply = BAD; heard.length = 0;
  assert.equal((await pay(c, r.id)).status, 502); assert.equal(await money(c), 100000);
  await until(() => about(r.reference).length); assert.equal(JSON.parse(about(r.reference)[0].body).data.status, 'FAILED');
});

test('slow network: processing first, the result comes when the order settles', async () => {
  const { settleOrder } = require('../lib/purchase');
  const c = await person(); const r = await ask(); reply = WAIT; heard.length = 0;
  assert.equal((await pay(c, r.id)).status, 202); assert.equal((await B.getForPartner(p, r.id)).status, 'PROCESSING'); assert.equal(about(r.reference).length, 0);
  const o = await db.order.findFirst({ where: { customerId: c.id } }); await settleOrder(o, 'SUCCESS', OK);
  await until(() => about(r.reference).length); assert.equal(JSON.parse(about(r.reference)[0].body).data.status, 'DONE');
});

test('data: the plan is chosen here; the result has its code and face value', async () => {
  const c = await person(); const r = await ask({ service: 'DATA', amount: undefined }); reply = OK; heard.length = 0;
  const i = { ...input, service: 'DATA', serviceID: 'mtn-data', variationCode: 'mtn-1gb', amount: 800 };
  await B.check(c.id, r.id, i); assert.equal((await pay(c, r.id, i)).status, 201);
  const v = await B.getForPartner(p, r.id); assert.equal(v.plan, 'mtn-1gb'); assert.equal(v.amount, 800);
});

test('others: after payment only the payer sees it; cancelled, expired and removed apps cannot be paid', async () => {
  const c = await person(); const d = await person(); reply = OK;
  const r = await ask(); await B.getForCustomer(d.id, r.id); await pay(c, r.id); await assert.rejects(B.getForCustomer(d.id, r.id), { status: 404 }); assert.equal((await B.getForCustomer(c.id, r.id)).status, 'DONE');
  const x = await ask(); await B.cancel(c.id, x.id); assert.equal((await pay(c, x.id)).status, 409); assert.equal((await B.getForPartner(p, x.id)).status, 'CANCELLED'); await assert.rejects(B.cancel(c.id, x.id));
  const e = await ask(); await db.buyRequest.updateMany({ where: { id: e.id }, data: { expiresAt: new Date(Date.now() - 1000) } }); await assert.rejects(B.check(c.id, e.id, input), { code: 'EXPIRED' });
  const g = await ask(); const before = await money(c); await B.revokePartner(p.id); await assert.rejects(B.check(c.id, g.id, input)); assert.equal((await pay(c, g.id)).status, 409); assert.equal(await money(c), before);
});
