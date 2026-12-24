// One clock for the repeating background jobs, so the database can sleep.
//
// Neon (free plan) puts the database to sleep after 5 minutes with no
// queries, and only bills compute while it's awake. Jobs that each ran on
// their own timer (some every minute) kept it awake all day. Now:
//  • while people are using the app (an API request in the last
//    BUSY_FOR minutes) the database is awake anyway, so jobs keep their
//    normal pace;
//  • when it's quiet, every job that's due runs together, at most once
//    every QUIET_EVERY minutes, and the database sleeps in between;
//  • the moment someone comes back, anything due runs straight away
//    (e.g. a paused provider reopens before their purchase).
// Webhooks are API requests too, so money coming in wakes things up.
// QUIET_JOBS=off in the environment turns the quiet spacing off.

const MIN = 60 * 1000;
const BUSY_FOR = 15 * MIN;
// When quiet, jobs run together once every 2 hours in the day and once
// every 6 hours at night (00:00–06:00 Lagos), so the database can sleep
// (each run wakes Neon for at least 5 minutes). Webhooks and customers
// count as "busy", so money coming in or someone buying is never delayed.
// QUIET_EVERY_MIN / QUIET_NIGHT_MIN in the environment change these.
const envMin = (name, fallback) => { const n = Number(process.env[name]); return Number.isFinite(n) && n >= 5 ? n * MIN : fallback; };
const QUIET_EVERY = envMin('QUIET_EVERY_MIN', 120 * MIN);
const QUIET_NIGHT = envMin('QUIET_NIGHT_MIN', 360 * MIN);
const lagosHour = (now) => new Date(now + 60 * MIN).getUTCHours();
const quietGap = (now) => (lagosHour(now) < 6 ? QUIET_NIGHT : QUIET_EVERY);
const TICK = 30 * 1000;

// Only app API calls count (not bots poking random pages), and not the
// health/status checks that uptime monitors make.
const COUNTS = /^\/api\//;
// The quick-login screen gets the fingerprint check ready in the background:
// that's a phone left open, not someone using the app. The owner dashboard
// (owner-hub) checking today's numbers isn't app use either.
const IGNORE = /^\/api\/(health|status|owner\/summary)(\/|$)|^\/api\/auth\/quick\/biometric-options$/;
// Only answers that worked count (bots poking at /api/... get 404/401 and
// must not keep the database awake).

const jobs = [];
let lastActive = 0;
let lastQuietBatch = 0;
let timer = null;
let inFlight = 0;
let lastJobEnd = 0;
let sleeping = false;
// Quiet for this long with nothing running: close the database connections
// so Neon can suspend (open idle connections can keep it awake). Prisma
// opens them again by itself on the next query.
const CLOSE_AFTER = 2 * MIN;

const quietOff = () => String(process.env.QUIET_JOBS || '').toLowerCase() === 'off';
const isBusy = (now = Date.now()) => quietOff() || now - lastActive < BUSY_FOR;

function runJob(j, now = Date.now()) {
  j.running = true;
  sleeping = false;
  j.last = now;
  Promise.resolve()
    .then(() => j.fn())
    .catch((e) => console.error(`${j.name} failed:`, e?.message || e))
    .finally(() => { j.running = false; lastJobEnd = Date.now(); });
}

function tick(now = Date.now()) {
  const busy = isBusy(now);
  if (!busy && now - lastQuietBatch < quietGap(now)) return 0;
  const due = jobs.filter((j) => !j.running && now - j.last >= j.ms);
  if (!due.length) return 0;
  if (!busy) lastQuietBatch = now;
  due.forEach((j) => runJob(j, now));
  return due.length;
}

// When quiet, nothing running and no request in progress: let the database sleep.
function maybeSleep(now = Date.now()) {
  if (sleeping || isBusy(now) || inFlight > 0 || jobs.some((j) => j.running)) return false;
  if (now - Math.max(lastActive, lastJobEnd) < CLOSE_AFTER) return false;
  if (process.env.ZP_TEST === '1') { sleeping = true; return true; }
  sleeping = true;
  Promise.resolve().then(() => require('./prisma').$disconnect()).catch(() => {});
  return true;
}

function ensureTimer() {
  if (timer) return;
  timer = setInterval(() => { tick(); maybeSleep(); }, TICK);
  timer.unref?.();
}

// every('name', ms, fn, { firstAfter }) — fn runs about every ms
// (first run after firstAfter, default ms), spaced out when quiet.
function every(name, ms, fn, { firstAfter } = {}) {
  const first = firstAfter ?? ms;
  jobs.push({ name, ms, fn, last: Date.now() + first - ms, running: false });
  ensureTimer();
}

// Express middleware: notes real activity; waking from quiet runs due jobs.
function activity(req, res, next) {
  inFlight += 1; sleeping = false;
  let done = false;
  const end = () => {
    if (done) return; done = true; inFlight = Math.max(0, inFlight - 1);
    if (req.method === 'OPTIONS' || req.method === 'HEAD' || !COUNTS.test(req.path || '') || IGNORE.test(req.path || '')) return;
    if (res.statusCode >= 400) return;
    const now = Date.now();
    const wasQuiet = !isBusy(now);
    lastActive = now;
    if (wasQuiet && jobs.length) setImmediate(() => tick());
  };
  res.on('finish', end); res.on('close', end);
  next();
}

function status() {
  const now = Date.now();
  return { busy: isBusy(now), quietEveryMin: quietGap(now) / MIN, quietDayMin: QUIET_EVERY / MIN, quietNightMin: QUIET_NIGHT / MIN, busyForMin: BUSY_FOR / MIN, off: quietOff(), jobs: jobs.map((j) => ({ name: j.name, everyMin: Math.round(j.ms / MIN), lastRun: new Date(j.last) })) };
}

module.exports = { every, activity, tick, maybeSleep, status, isBusy, BUSY_FOR, QUIET_EVERY, _reset: () => { jobs.length = 0; lastActive = 0; lastQuietBatch = 0; inFlight = 0; lastJobEnd = 0; sleeping = false; }, _sleeping: () => sleeping };
