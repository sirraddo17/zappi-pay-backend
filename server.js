require('dotenv').config();
const express = require('express');
const cors = require('cors');

const authRouter = require('./routes/auth.routes');
const walletRouter = require('./routes/wallet.routes');
const vtpassRouter = require('./routes/vtpass.routes');
const adminRouter = require('./routes/admin.routes');
const supportRouter = require('./routes/support.routes');
const notificationRouter = require('./routes/notification.routes');
const broadcastRouter = require('./routes/broadcast.routes');
const airtimeCashRouter = require('./routes/airtimecash.routes');
const securityRouter = require('./routes/security.routes');
const referralRouter = require('./routes/referral.routes');
const savedRouter = require('./routes/saved.routes');
const bankFundingRouter = require('./routes/bankfunding.routes');
const bankTransferRouter = require('./routes/banktransfer.routes');
const reportsRouter = require('./routes/reports.routes');
const extrasRouter = require('./routes/extras.routes');
const growthRouter = require('./routes/growth.routes');
const customersRouter = require('./routes/customers.routes');
const aiRouter = require('./routes/ai.routes');
const engageRouter = require('./routes/engage.routes');
const escalationsRouter = require('./routes/escalations.routes');
const savingsRouter = require('./routes/savings.routes');
const challengesRouter = require('./routes/challenges.routes');
const moneyRouter = require('./routes/money.routes');
const statusRouter = require('./routes/status.routes');
const remindersRouter = require('./routes/reminders.routes');
const giftsRouter = require('./routes/gifts.routes');
const promiseRouter = require('./routes/promise.routes');
const dealsRouter = require('./routes/deals.routes');
const shopRouter = require('./routes/shop.routes');
const profitBookRouter = require('./routes/profitbook.routes');
const familyRouter = require('./routes/family.routes');
const rewardSplitRouter = require('./routes/rewardsplit.routes');
const selfProtectRouter = require('./routes/selfprotect.routes');
const insightsRouter = require('./routes/insights.routes');
const epinsRouter = require('./routes/epins.routes');
const adVideoRouter = require('./routes/advideo.routes');
const heygenRouter = require('./routes/heygen.routes');
const { startScheduler } = require('./lib/schedules');
const { startOrderSweeper } = require('./lib/purchase');
const { startDailySummary } = require('./lib/dailySummary');

const app = express();

app.disable('x-powered-by');
// Email owners about crashes and repeated failures (lib/errorAlerts.js).
require('./lib/errorAlerts').installCrashHandlers();
// Only our own websites may call the API from a browser. Requests with
// no Origin (payment webhooks, server-to-server, the Android app's own
// calls) are not affected. CORS_ORIGINS on Render adds more addresses;
// CORS_ALLOW_ALL=1 is the emergency switch.
const ALLOWED_ORIGINS = [
  /^https:\/\/([a-z0-9-]+\.)?zappipay\.com\.ng$/,
  /^https:\/\/zappi-pay-frontend[a-z0-9-]*\.vercel\.app$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
  ...String(process.env.CORS_ORIGINS || '').split(',').map((x) => x.trim().replace(/\/$/, '')).filter(Boolean),
];
const blockedOrigins = new Set();
const originOk = (origin) => !origin || process.env.CORS_ALLOW_ALL === '1' || ALLOWED_ORIGINS.some((o) => (o instanceof RegExp ? o.test(origin) : o === origin));
app.use(cors({
  origin(origin, cb) {
    const ok = originOk(origin);
    if (!ok && !blockedOrigins.has(origin)) { blockedOrigins.add(origin); console.warn(`CORS: blocked browser calls from ${origin} (add it to CORS_ORIGINS if it is ours)`); }
    cb(null, ok);
  },
  maxAge: 600,
}));
// Attack watch (lib/attackWatch.js): refuse blocked addresses, catch
// scanners, note calls from other websites.
const attackWatch = require('./lib/attackWatch');
app.use(attackWatch.guard);
// Notes when people are using the app, so background jobs can space out
// (and the database can sleep) when nobody is — see lib/quietClock.js.
app.use(require('./lib/quietClock').activity);
app.use((req, res, next) => {
  const o = req.headers.origin;
  if (o && !originOk(o)) attackWatch.record('CORS_BLOCKED', req, { detail: `From ${String(o).slice(0, 100)}` });
  next();
});
app.use(require('./lib/errorAlerts').watchResponses);
// Security headers and request limits (lib/protect.js).
app.use(require('./lib/protect').securityHeaders);
app.use(require('./lib/protect').rateLimit);
// Gzip API responses — lists of plans, orders and transactions shrink
// by 70-80%, which matters most on slow mobile data.
app.use(require('compression')());
// Default is 100kb, far too small for a base64-encoded profile
// photo — raised to cover that (matched by the 2MB cap on the
// avatar field itself in auth.routes.js) without leaving the limit
// unbounded.
// rawBody is kept for webhook signature checks (the signature is over
// the exact bytes the payment provider sent).
app.use(express.json({ limit: '6mb', verify: (req, res, buf) => { req.rawBody = buf; } }));

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'zappi-pay-backend' }));

// Owner dashboard (owner-hub on the VPS): today's numbers, key-protected, off unless OWNER_KEY is set.
app.get('/api/owner/summary', async (req, res) => {
  const { ownerKeyOk, buildOwnerSummary } = require('./lib/ownerSummary');
  if (!process.env.OWNER_KEY) return res.status(404).json({ error: 'Not found' });
  if (!ownerKeyOk(req)) return res.status(401).json({ error: 'Wrong key' });
  // Cached so the dashboard's regular checks don't keep the database awake:
  // 2 minutes while people use the app, 30 minutes when it's quiet.
  try {
    const ttl = require('./lib/quietClock').isBusy() ? 2 * 60 * 1000 : 30 * 60 * 1000;
    const c = app.locals.ownerSummary;
    if (!c || Date.now() - c.at > ttl) app.locals.ownerSummary = { at: Date.now(), body: await buildOwnerSummary() };
    res.set('Cache-Control', 'no-store'); res.json(app.locals.ownerSummary.body);
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Support staff (role SUPPORT) may only reach customer-care admin routes;
// everything sensitive needs an owner (lib/staffAccess.js).
app.use('/api', require('./lib/staffAccess').staffGate);
// Demo / screenshot mode: masks names, phones, keys… in admin answers.
app.use(require('./lib/demoMask').middleware);
app.use('/api', require('./routes/disputes.routes'));
app.use('/api', escalationsRouter);
app.use('/api', savingsRouter);
app.use('/api', challengesRouter);
app.use('/api', require('./routes/waitlist.routes'));
app.use('/api', moneyRouter);
app.use('/api', statusRouter);
app.use('/api', require('./routes/unmatched.routes'));
app.use('/api', require('./routes/moneyops.routes'));
app.use('/api', require('./routes/supportops.routes'));
app.use('/api', require('./routes/planfixes.routes'));
app.use('/api', remindersRouter);
app.use('/api', giftsRouter);
app.use('/api', promiseRouter);
app.use('/api', dealsRouter);
app.use('/api', shopRouter);
app.use('/api', profitBookRouter);
app.use('/api', familyRouter);
app.use('/api', rewardSplitRouter);
app.use('/api', selfProtectRouter);
app.use('/api', insightsRouter);
app.use('/api', epinsRouter);
app.use('/api', adVideoRouter);
app.use('/api', heygenRouter);
app.use('/api', require('./routes/attackwatch.routes'));
app.use('/api', require('./routes/payrequests.routes'));
app.use('/api', require('./routes/flutterwave.routes'));
app.use('/api', require('./routes/golive.routes'));
app.use('/api', require('./routes/database.routes'));
app.use('/api', require('./routes/code.routes'));
app.use('/api', require('./routes/ledger.routes'));
app.use('/api', require('./routes/subscriptions.routes'));
app.use('/api', require('./routes/squad.routes'));
app.use('/api', require('./routes/nomba.routes'));
app.use('/api', require('./routes/circles.routes'));
app.use('/api', require('./routes/features.routes'));
app.use('/api', require('./routes/services.routes'));
app.use('/api', require('./routes/partners.routes'));
app.use('/api', require('./routes/connect.routes'));
app.use('/api', require('./routes/buyRequests.routes'));

// Before adminRouter so /admin/customers/list isn't taken as a customer id.
app.use('/api', customersRouter);
app.use('/api', authRouter);
app.use('/api', walletRouter);
app.use('/api', vtpassRouter);
app.use('/api', adminRouter);
app.use('/api', supportRouter);
app.use('/api', notificationRouter);
app.use('/api', broadcastRouter);
app.use('/api', airtimeCashRouter);
app.use('/api', securityRouter);
app.use('/api', referralRouter);
app.use('/api', savedRouter);
app.use('/api', bankFundingRouter);
app.use('/api', bankTransferRouter);
app.use('/api', reportsRouter);
app.use('/api', extrasRouter);
app.use('/api', growthRouter);
app.use('/api', aiRouter);
app.use('/api', require('./routes/compliance.routes'));
app.use('/api', require('./routes/bvn.routes'));
app.use('/api', engageRouter);

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Something went wrong.' });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`zappi-pay-backend listening on port ${PORT}`);
  // Runs scheduled top-ups when they're due (see lib/schedules.js).
  startScheduler();
  startOrderSweeper();
  require('./lib/epins').startSweeper();
  require('./lib/adminRadar').startJobs();
  require('./lib/manualFundingWatch').start();
  require('./lib/dbHealth').start();
  require('./lib/cashback').startExpiry();
  require('./lib/attackWatch').start();
  require('./lib/festivals').start();
  require('./lib/flutterwave').startSweeper();
  require('./lib/squad').startSweeper();
  require('./lib/circles').startJob();
  require('./lib/disputes').startJob();
  require('./routes/features.routes').startJobs();
  require('./routes/services.routes').startJobs();
  require('./routes/partners.routes').startJobs();
  startDailySummary();
  require('./lib/backup').start();
  require('./lib/savings').startSavingsTimer();
  require('./lib/contest').armContestTimer();
  require('./lib/reminders').startReminders();
  require('./lib/family').startFamilyTimer();
  require('./lib/rewardSplit').startRewardSplitTimer();
  require('./lib/adminInsights').startInsights();
  // Daily VTpass plan-code check (removed/added codes, price changes).
  require('./lib/planWatch').start();
  // Daily Monnify reconciliation and the Monday weekly report (lib/aiOps.js).
  require('./lib/aiOps').start();
  // Hourly error watch with an "Ask the AI to fix this" link (lib/devOps.js).
  require('./lib/devOps').start();
  // Notes the running commit and runs a self-check 60s after start.
  require('./lib/deployCheck').start();
});
