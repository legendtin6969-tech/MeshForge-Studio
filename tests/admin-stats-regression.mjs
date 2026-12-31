import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker from '../apps/worker/src/index.ts';

const ADMIN_TOKEN = 'test-admin-stats-token-123456';
const SESSION_SECRET = 'test-session-secret-stats-0123456789';
const DL_SECRET = 'test-dl-secret-stats-fedcba987654';
const WORKER_SECRET = 'test-worker-secret-stats-12345678';
const RELAY_SECRET = 'test-relay-secret-stats-abcdef12';

function createD1Shim(db) {
  const wrapStmt = (sql, params = []) => ({
    bind: (...nextParams) => wrapStmt(sql, nextParams),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) || [] }),
    run: async () => {
      const info = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(info.changes || 0), last_row_id: Number(info.lastInsertRowid || 0) } };
    },
  });
  return {
    prepare: (sql) => wrapStmt(sql),
    exec: async (sql) => { db.exec(sql); },
  };
}

const sqlite = new DatabaseSync(':memory:');
const migDir = path.resolve('apps/worker/migrations');
for (const file of fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
  sqlite.exec(fs.readFileSync(path.join(migDir, file), 'utf8'));
}
const DB = createD1Shim(sqlite);

const env = {
  DB,
  RELAY_STORAGE_URL: 'http://127.0.0.1:1',
  RELAY_STORAGE_SECRET: RELAY_SECRET,
  SESSION_SECRET,
  DOWNLOAD_TOKEN_SECRET: DL_SECRET,
  WORKER_SECRET,
  ADMIN_TOKEN,
  POLICY_REGION: 'sg_strict',
};

async function call(pathname, opts = {}) {
  const headers = new Headers(opts.headers || {});
  if (opts.admin !== false && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${ADMIN_TOKEN}`);
  }
  const req = new Request(`https://studio.example.com${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body,
  });
  Object.defineProperty(req, 'cf', { value: { country: 'SG' }, configurable: true });
  return worker.fetch(req, env);
}

const now = Date.now();
const twoHoursAgo = now - 2 * 3600_000;
const twoDaysAgo = now - 2 * 86400_000;

// Seed 1 real user (active 2h ago) and 1 internal user (active 2 days ago)
sqlite.prepare(
  `INSERT INTO users (id, google_sub, email, email_verified, display_name, role, is_internal, is_banned, free_limit, free_remaining, free_reserved, created_at, updated_at, last_login_at)
   VALUES (?, ?, ?, 1, ?, 'user', ?, 0, 3, 3, 0, ?, ?, ?)`,
).run('usr_real001', 'sub_real', 'real@example.com', 'Real User', 0, twoHoursAgo, twoHoursAgo, twoHoursAgo);

sqlite.prepare(
  `INSERT INTO users (id, google_sub, email, email_verified, display_name, role, is_internal, is_banned, free_limit, free_remaining, free_reserved, created_at, updated_at, last_login_at)
   VALUES (?, ?, ?, 1, ?, 'user', ?, 0, 4, 3, 0, ?, ?, ?)`,
).run('usr_int001', 'sub_int', 'int@example.com', 'Internal User', 1, twoDaysAgo, twoDaysAgo, twoDaysAgo);

// Seed legacy sessions for FK compatibility
sqlite.prepare(
  `INSERT INTO sessions (id, recovery_code, free_remaining, free_reserved, paid_credits, paid_reserved, created_at, updated_at)
   VALUES ('usr_real001', 'G-REAL', 0, 0, 0, 0, ?, ?),
          ('usr_int001', 'G-INT', 0, 0, 0, 0, ?, ?),
          ('ses_legacy001', 'MF-LEG', 0, 0, 0, 0, ?, ?)`,
).run(now, now, now, now, now, now);

// Seed 1 job for real user (initially real), 1 job for internal user (stale is_internal=0), and 1 legacy NULL-user job (is_internal=0)
const insertJob = sqlite.prepare(
  `INSERT INTO jobs (id, session_id, user_id, is_internal, input_sha256, input_ext, input_size, remove_bg, status, quota_source, quality_tier, entitlement, created_at, expires_at)
   VALUES (?, ?, ?, ?, 'sha', 'png', 100, 1, 'succeeded', 'free', 'fast', 'unlocked', ?, ?)`,
);
insertJob.run('job_real_u1', 'usr_real001', 'usr_real001', 0, twoHoursAgo, now + 86400_000);
insertJob.run('job_int_stale', 'usr_int001', 'usr_int001', 0, twoDaysAgo, now + 86400_000);
insertJob.run('job_legacy_ses', 'ses_legacy001', null, 0, twoDaysAgo, now + 86400_000);

// Seed downloads for all 3 jobs + 1 sample download by internal user + 1 sample download by real anon + 1 by __admin__
const insertDl = sqlite.prepare(
  `INSERT INTO download_events (id, job_id, session_id, asset_type, created_at) VALUES (?, ?, ?, ?, ?)`,
);
insertDl.run('dl_1', 'job_real_u1', 'usr_real001', 'full_pbr', twoHoursAgo);
insertDl.run('dl_2', 'job_int_stale', 'usr_int001', 'full_pbr', twoDaysAgo);
insertDl.run('dl_3', 'job_legacy_ses', 'ses_legacy001', 'full_pbr', twoDaysAgo);
insertDl.run('dl_4', null, 'usr_int001', 'sample_pbr', twoDaysAgo);
insertDl.run('dl_5', null, null, 'sample_pbr', twoHoursAgo);
insertDl.run('dl_6', null, '__admin__', 'sample_pbr', twoHoursAgo);

// Seed visitor pings: 1 real desktop (pv=5, 2h ago), 1 real mobile (pv=3, 2d ago), 1 real other device (pv=2, 2d ago), 1 internal desktop (pv=66, 2h ago)
const insertVis = sqlite.prepare(
  `INSERT INTO visitor_pings (visitor_hash, first_seen_at, last_seen_at, page_views, is_tester, is_internal, last_device)
   VALUES (?, ?, ?, ?, ?, ?, ?)`,
);
insertVis.run('v_real_desk', twoHoursAgo, twoHoursAgo, 5, 0, 0, 'desktop');
insertVis.run('v_real_mob', twoDaysAgo, twoDaysAgo, 3, 0, 0, 'mobile');
insertVis.run('v_real_other', twoDaysAgo, twoDaysAgo, 2, 0, 0, 'unknown');
insertVis.run('v_int_desk', twoDaysAgo, twoHoursAgo, 66, 1, 1, 'desktop');

// 1. Verify initial metrics
let metrics = await (await call('/api/admin/metrics')).json();
assert.equal(metrics.userStats.realUsers, 1);
assert.equal(metrics.userStats.internalUsers, 1);
assert.equal(metrics.userStats.active24h, 1, 'active24h must exclude internal users');
assert.equal(metrics.userStats.active7d, 1, 'active7d must exclude internal users');

assert.equal(metrics.visitors.uniqueRealVisitors, 3);
assert.equal(metrics.visitors.internalVisitors, 1);
assert.equal(metrics.visitors.totalPageViews, 10, 'totalPageViews must exclude internal visitors');
assert.equal(metrics.visitors.internalPageViews, 66);
assert.equal(metrics.visitors.last7dVisitors, 3, 'last7dVisitors must exclude internal visitors');
assert.equal(metrics.visitors.last24hVisitors, 1);
assert.equal(
  metrics.visitors.desktopVisitors + metrics.visitors.mobileVisitors + metrics.visitors.otherDeviceVisitors,
  metrics.visitors.uniqueRealVisitors,
  'device breakdown must sum to uniqueRealVisitors',
);

// Effective internal joins users.is_internal even before backfill
assert.equal(metrics.jobsInternal, 1, 'stale job of internal user must count as internal via JOIN');
assert.equal(metrics.jobsReal, 2);
assert.equal(metrics.recentJobs.find((j) => j.id === 'job_int_stale')?.isInternal, true);
assert.equal(metrics.downloads.generatedFullDownloads, 2, 'real downloads include real user + legacy job until marked internal');
assert.equal(metrics.downloads.uniqueJobsDownloaded, 2);
assert.equal(metrics.downloads.internalFullDownloads, 1);
assert.equal(metrics.downloads.sampleDownloads, 1, 'sample downloads must exclude internal user and __admin__');

// 2. Toggle real user -> internal via POST /api/admin/users/:id (must cascade jobs.is_internal)
const toggleUserRes = await call('/api/admin/users/usr_real001', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ isInternal: true }),
});
assert.equal(toggleUserRes.status, 200);
assert.equal(sqlite.prepare(`SELECT is_internal FROM jobs WHERE id = 'job_real_u1'`).get().is_internal, 1);

metrics = await (await call('/api/admin/metrics')).json();
assert.equal(metrics.jobsInternal, 2);
assert.equal(metrics.jobsReal, 1);
assert.equal(metrics.downloads.generatedFullDownloads, 1);
assert.equal(metrics.downloads.internalFullDownloads, 2);

// 3. Toggle legacy NULL-user job -> internal via POST /api/admin/jobs/:id
const toggleJobRes = await call('/api/admin/jobs/job_legacy_ses', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ isInternal: true }),
});
assert.equal(toggleJobRes.status, 200);
assert.equal((await toggleJobRes.json()).isInternal, true);

metrics = await (await call('/api/admin/metrics')).json();
assert.equal(metrics.jobsInternal, 3);
assert.equal(metrics.jobsReal, 0);
assert.equal(metrics.downloads.generatedFullDownloads, 0);
assert.equal(metrics.downloads.uniqueJobsDownloaded, 0);
assert.equal(metrics.downloads.internalFullDownloads, 3);

// 4. Toggle legacy job back to real -> real counts return
const toggleBackRes = await call('/api/admin/jobs/job_legacy_ses', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ isInternal: false }),
});
assert.equal(toggleBackRes.status, 200);
metrics = await (await call('/api/admin/metrics')).json();
assert.equal(metrics.jobsReal, 1);
assert.equal(metrics.jobsInternal, 2);
assert.equal(metrics.downloads.generatedFullDownloads, 1);

// 5. Missing job returns 404, unauthenticated returns 401
assert.equal((await call('/api/admin/jobs/job_does_not_exist', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ isInternal: true }),
})).status, 404);
assert.equal((await call('/api/admin/jobs/job_legacy_ses', {
  admin: false,
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ isInternal: true }),
})).status, 401);

// 6. Visit tracking must NOT mark anonymous or real logged-in users as is_tester=1
const visitRes = await call('/api/analytics/visit', {
  admin: false,
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0',
  },
  body: JSON.stringify({ device: 'desktop' }),
});
assert.equal(visitRes.status, 200);
const latestVis = sqlite.prepare(`SELECT is_tester, is_internal FROM visitor_pings ORDER BY last_seen_at DESC LIMIT 1`).get();
assert.equal(latestVis.is_tester, 0);
assert.equal(latestVis.is_internal, 0);

console.log('ALL ADMIN STATS REGRESSION CHECKS PASSED');
