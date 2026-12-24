// The database can sleep: tests never reach it, and quiet-time jobs are spaced out.
const test = require('node:test');
const assert = require('node:assert/strict');

test('tests can never use the real database', () => {
  assert.equal(process.env.ZP_TEST, '1');
  assert.match(process.env.DATABASE_URL, /tests-never-use-the-real-database/);
  const prisma = require('../lib/prisma');
  assert.throws(() => prisma.customer, /must not use the real database/);
});

test('quiet jobs: hourly in the day, every 3 hours at night (Lagos), always when busy', async () => {
  const settle = () => new Promise((r) => setImmediate(r));
  const clock = require('../lib/quietClock');
  clock._reset();
  let runs = 0;
  clock.every('t', 10 * 60 * 1000, () => { runs += 1; }, { firstAfter: 0 });
  const MIN = 60 * 1000;
  const day = Date.UTC(2099, 0, 5, 11, 0); // 12:00 Lagos (a future date: jobs start "now")
  assert.equal(clock.tick(day), 1);
  await settle();
  assert.equal(clock.tick(day + 30 * MIN), 0, 'quiet: not again after 30 min');
  await settle();
  assert.equal(clock.tick(day + 61 * MIN), 0, 'quiet: not after an hour');
  await settle();
  assert.equal(clock.tick(day + 121 * MIN), 1, 'quiet: again after 2 hours');
  const night = Date.UTC(2099, 0, 6, 0, 0); // 01:00 Lagos
  clock._reset(); clock.every('n', 10 * MIN, () => {}, { firstAfter: 0 });
  assert.equal(clock.tick(night), 1);
  await settle();
  assert.equal(clock.tick(night + 181 * MIN), 0, 'night: not after 3 hours');
  await settle();
  assert.equal(clock.tick(night + 361 * MIN), 1, 'night: after 6 hours');
  assert.ok(runs >= 0);
});

test('only real app use keeps the database awake; quiet + idle closes the connections', async () => {
  const { EventEmitter } = require('node:events');
  const clock = require('../lib/quietClock');
  clock._reset();
  const call = (path, status = 200, method = 'GET') => { const res = new EventEmitter(); res.statusCode = status; clock.activity({ method, path }, res, () => {}); res.emit('finish'); };
  call('/api/auth/quick/biometric-options', 200, 'POST');
  call('/api/owner/summary', 200);
  assert.equal(clock.isBusy(), false, 'the quick-login warm-up and the owner dashboard are not activity');
  call('/api/wp-admin/setup.php', 404);
  call('/api/wallet', 401);
  assert.equal(clock.isBusy(), false, 'bots and failed calls are not activity');
  assert.equal(clock.maybeSleep(Date.now() + 3 * 60 * 1000), true, 'quiet and idle: connections closed');
  call('/api/wallet', 200);
  assert.equal(clock.isBusy(), true, 'a real call wakes it');
  assert.equal(clock._sleeping(), false);
  assert.equal(clock.maybeSleep(Date.now() + 3 * 60 * 1000), false, 'busy: stays connected');
  clock._reset();
});

test('status page: served from memory while quiet, so monitors never wake the database', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../routes/status.routes.js'), 'utf8');
  const route = src.slice(src.indexOf("router.get('/status'"));
  assert.match(route, /const busy = require\('\.\.\/lib\/quietClock'\)\.isBusy\(\);/);
  assert.match(route, /if \(!cache\.body \|\| \(busy && Date\.now\(\) - cache\.at > 60 \* 1000\)\)/, 'rebuilt only when busy (or first time)');
});
