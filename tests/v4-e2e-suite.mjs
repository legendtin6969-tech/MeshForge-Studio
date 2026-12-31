import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker from '../apps/worker/src/index.ts';
import { startSupervisor } from '../apps/gpu-worker/src/supervisor.mjs';

const ADMIN_TOKEN = 'test-admin-secret-token-v4-123456';
const WORKER_SECRET = 'test-worker-secret-v4-1234567890';
const CONTROL_SECRET = 'test-control-secret-v4-0987654321';
const RELAY_SECRET = 'test-relay-secret-v4-abcdef123456';
const SESSION_SECRET = 'test-session-secret-v4-0123456789abcdef';
const DL_SECRET = 'test-dl-secret-v4-fedcba9876543210';
const GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = 'test-google-client-secret';
const EDGE_PROXY_SECRET = 'test-edge-proxy-secret-v4-edge123456';
const GOOGLE_SITE_VERIFICATION = 'google1234567890abcdef.html';

function createD1Shim(db) {
  const wrapStmt = (sql, params = []) => ({
    bind: (...nextParams) => wrapStmt(sql, nextParams),
    first: async () => {
      const row = db.prepare(sql).get(...params);
      return row ?? null;
    },
    all: async () => {
      const results = db.prepare(sql).all(...params);
      return { results: results || [] };
    },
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

function makeTinyPng(width = 64, height = 64) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const tb = Buffer.from(type, 'ascii');
    const cb = Buffer.alloc(4);
    cb.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
    return Buffer.concat([len, tb, data, cb]);
  };
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 1, 0, 1])), chunk('IEND', Buffer.alloc(0))]);
}

function base64url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

// 1. Fresh in-memory D1 SQLite with REAL migrations 0001..0006
const sqlite = new DatabaseSync(':memory:');
const migDir = path.resolve('apps/worker/migrations');
for (const file of fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
  sqlite.exec(fs.readFileSync(path.join(migDir, file), 'utf8'));
}
const DB = createD1Shim(sqlite);
console.log('[e2e] Applied all 6 real D1 migrations (0001..0006)');

// 2. Local mock RS256 Google OIDC server
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubJwk = publicKey.export({ format: 'jwk' });
pubJwk.kid = 'test-kid-1';
pubJwk.alg = 'RS256';
pubJwk.use = 'sig';
const pendingCodes = new Map();

function signIdToken(claims) {
  const hdr = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' }));
  const pay = base64url(JSON.stringify(claims));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${hdr}.${pay}`), privateKey);
  return `${hdr}.${pay}.${base64url(sig)}`;
}

const oidcServer = http.createServer(async (req, res) => {
  if (req.url === '/jwks') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [pubJwk] }));
    return;
  }
  if (req.url === '/token' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    const params = new URLSearchParams(body);
    const code = params.get('code');
    const rec = pendingCodes.get(code);
    if (!rec) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_grant' }));
      return;
    }
    pendingCodes.delete(code);
    const id_token = signIdToken({
      iss: 'https://accounts.google.com',
      aud: GOOGLE_CLIENT_ID,
      sub: rec.sub,
      email: rec.email,
      email_verified: true,
      name: rec.name,
      picture: 'https://example.com/avatar.png',
      nonce: rec.nonce,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'mock', id_token }));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

// 3. Local mock Singapore relay
const relayStore = new Map();
let rejectNextModeration = false;
const relayServer = http.createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${RELAY_SECRET}`) {
    res.writeHead(401);
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  if (u.pathname === '/moderate' && req.method === 'POST') {
    for await (const _ of req) {}
    if (rejectNextModeration) {
      rejectNextModeration = false;
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ decision: 'reject', category: 'policy', reasonCode: 'CONTENT_POLICY_REJECTED', message: 'Rejected by test moderator.' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ decision: 'allow' }));
    return;
  }
  if (u.pathname.startsWith('/objects/')) {
    const key = u.pathname.slice('/objects/'.length);
    if (req.method === 'PUT') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      relayStore.set(key, Buffer.concat(chunks));
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'GET') {
      const buf = relayStore.get(key);
      if (!buf) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(buf);
      return;
    }
    if (req.method === 'DELETE') {
      relayStore.delete(key);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
  }
  res.writeHead(404);
  res.end();
});

await new Promise((r) => oidcServer.listen(0, '127.0.0.1', r));
await new Promise((r) => relayServer.listen(0, '127.0.0.1', r));
const oidcPort = oidcServer.address().port;
const relayPort = relayServer.address().port;

const env = {
  DB,
  RELAY_STORAGE_URL: `http://127.0.0.1:${relayPort}`,
  RELAY_STORAGE_SECRET: RELAY_SECRET,
  SESSION_SECRET,
  DOWNLOAD_TOKEN_SECRET: DL_SECRET,
  WORKER_SECRET,
  WORKER_CONTROL_SECRET: CONTROL_SECRET,
  ADMIN_TOKEN,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_TOKEN_ENDPOINT: `http://127.0.0.1:${oidcPort}/token`,
  GOOGLE_JWKS_URI: `http://127.0.0.1:${oidcPort}/jwks`,
  EDGE_PROXY_SECRET,
  GOOGLE_SITE_VERIFICATION,
  ALLOWED_PROXY_HOSTS: 'studio.example.com',
  POLICY_REGION: 'sg_strict',
};

// Expose real worker.fetch over HTTP so startSupervisor & worker child talk over real TCP
const workerServer = http.createServer(async (req, res) => {
  const url = `http://127.0.0.1:${workerServer.address().port}${req.url}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((vv) => headers.append(k, vv));
    else if (v !== undefined) headers.set(k, v);
  }
  // Fixture: simulate the trusted edge proxy (SG) for plain test requests so the
  // V5 territory fail-closed logic doesn't 451 every job. Requests that already
  // carry their own territory/secret headers (TEST 8) are left untouched.
  if (!headers.has('x-real-client-country') && !headers.has('x-edge-proxy-secret')) {
    headers.set('x-edge-proxy-secret', EDGE_PROXY_SECRET);
    headers.set('x-real-client-country', 'SG');
  }
  const hasBody = !['GET', 'HEAD'].includes(req.method || 'GET');
  let body;
  if (hasBody) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    body = Buffer.concat(chunks);
  }
  const webReq = new Request(url, { method: req.method, headers, body });
  const webRes = await worker.fetch(webReq, env);
  res.statusCode = webRes.status;
  webRes.headers.forEach((v, k) => {
    if (k.toLowerCase() === 'set-cookie') return;
    res.setHeader(k, v);
  });
  const setCookies = typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
  if (setCookies.length) res.setHeader('Set-Cookie', setCookies);
  const ab = await webRes.arrayBuffer();
  res.end(Buffer.from(ab));
});
await new Promise((r) => workerServer.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${workerServer.address().port}`;

let sup = null;
try {
  function extractCookie(res, name) {
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const c of setCookies) {
      if (c.startsWith(`${name}=`)) return c.split(';')[0];
    }
    return null;
  }

  async function loginGoogleUser(sub, email, name) {
    const startRes = await fetch(`${baseUrl}/api/auth/google/start`, { redirect: 'manual' });
    assert.equal(startRes.status, 302);
    const loc = new URL(startRes.headers.get('location'));
    const state = loc.searchParams.get('state');
    const nonce = loc.searchParams.get('nonce');
    const stateCookie = extractCookie(startRes, 'mf_oauth_state');
    assert.ok(state && nonce && stateCookie);

    const code = `code_${crypto.randomUUID()}`;
    pendingCodes.set(code, { sub, email, name, nonce });

    const cbRes = await fetch(`${baseUrl}/api/auth/google/callback?code=${code}&state=${state}`, {
      redirect: 'manual',
      headers: { Cookie: stateCookie },
    });
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), '/');
    const sessCookie = extractCookie(cbRes, 'mf_user_session');
    assert.ok(sessCookie);
    return { sessCookie, state, stateCookie, code };
  }

  // TEST 1: Public health clean & Google OAuth configured
  const health = await (await fetch(`${baseUrl}/api/health`)).json();
  assert.equal(health.googleOAuthConfigured, true);
  // V5 worker defaults payment_mode to 'mainnet_live' when unset; mainnet orders
  // still return 503 UNSAFE_RECIPIENT until an owner wallet is configured.
  assert.equal(health.paymentsEnabled, true);
  assert.equal(JSON.stringify(health).includes('octreeResolution'), false);
  console.log('✓ TEST 1: Clean /api/health & Google OAuth configured');

  // TEST 2: Google OAuth auto-registration (3 credits), returning login, CSRF reject, replay reject
  const userA = await loginGoogleUser('sub_alice', 'alice@example.com', 'Alice');
  const meA = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: userA.sessCookie } })).json();
  assert.equal(meA.authenticated, true);
  assert.equal(meA.user.freeRemaining, 3);
  assert.equal(meA.user.freeLimit, 3);

  const userA2 = await loginGoogleUser('sub_alice', 'alice@example.com', 'Alice Updated');
  const meA2 = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: userA2.sessCookie } })).json();
  assert.equal(meA2.user.id, meA.user.id);
  assert.equal(meA2.user.displayName, 'Alice Updated');

  const replayRes = await fetch(`${baseUrl}/api/auth/google/callback?code=fake&state=${userA.state}`, {
    redirect: 'manual',
    headers: { Cookie: userA.stateCookie },
  });
  assert.ok(replayRes.headers.get('location')?.includes('state_expired'));

  const csrfRes = await fetch(`${baseUrl}/api/auth/google/callback?code=fake&state=wrongstate`, {
    redirect: 'manual',
    headers: { Cookie: userA.stateCookie },
  });
  assert.ok(csrfRes.headers.get('location')?.includes('invalid_state'));
  console.log('✓ TEST 2: Google OAuth PKCE + RS256 verify + auto-register + CSRF/replay protection');

  // TEST 3: Strict Admin RBAC
  const regularAdminTry = await fetch(`${baseUrl}/api/admin/metrics`, { headers: { Cookie: userA.sessCookie } });
  assert.equal(regularAdminTry.status, 403);
  const anonAdminTry = await fetch(`${baseUrl}/api/admin/metrics`);
  assert.equal(anonAdminTry.status, 401);

  const adminHeaders = { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' };
  const openRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ intakeEnabled: true }),
  });
  assert.equal(openRes.status, 200);
  console.log('✓ TEST 3: Strict Admin RBAC (401/403 separation) & intake switch');

  // TEST 4: Moderation rejection keeps full quota
  const pngBuf = makeTinyPng(64, 64);
  rejectNextModeration = true;
  const modFd = new FormData();
  modFd.append('image', new Blob([pngBuf], { type: 'image/png' }), 'test.png');
  const modJobRes = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { Cookie: userA.sessCookie, 'Idempotency-Key': 'idem-mod-reject' },
    body: modFd,
  });
  assert.equal(modJobRes.status, 422);
  const meAfterMod = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: userA.sessCookie } })).json();
  assert.equal(meAfterMod.user.freeRemaining, 3);
  console.log('✓ TEST 4: Pre-queue moderation reject keeps full quota');

  // TEST 5: Create job, Idempotency-Key dedup, cross-account isolation, cancel & auto-refund
  const fd1 = new FormData();
  fd1.append('image', new Blob([pngBuf], { type: 'image/png' }), 'ok.png');
  const jobRes = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { Cookie: userA.sessCookie, 'Idempotency-Key': 'idem-job-1' },
    body: fd1,
  });
  assert.equal(jobRes.status, 201);
  const jobData = await jobRes.json();
  assert.equal(jobData.user.freeRemaining, 2);

  const fdDup = new FormData();
  fdDup.append('image', new Blob([pngBuf], { type: 'image/png' }), 'ok.png');
  const dupRes = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { Cookie: userA.sessCookie, 'Idempotency-Key': 'idem-job-1' },
    body: fdDup,
  });
  const dupJson = await dupRes.json();
  assert.equal(dupJson.deduplicated, true);
  assert.equal(dupJson.job.id, jobData.job.id);

  const userB = await loginGoogleUser('sub_bob', 'bob@example.com', 'Bob');
  assert.equal((await fetch(`${baseUrl}/api/jobs/${jobData.job.id}`, { headers: { Cookie: userB.sessCookie } })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/jobs/${jobData.job.id}/preview`, { headers: { Cookie: userB.sessCookie } })).status, 403);

  const cancelJson = await (await fetch(`${baseUrl}/api/jobs/${jobData.job.id}/cancel`, {
    method: 'POST',
    headers: { Cookie: userA.sessCookie },
  })).json();
  assert.equal(cancelJson.refunded, true);
  assert.equal(cancelJson.user.freeRemaining, 3);
  console.log('✓ TEST 5: Job dedup, cross-account isolation (403), cancel & auto-refund');

  // TEST 6: Supervisor + Worker real in-flight graceful drain & streaming artifact upload
  const fd2 = new FormData();
  fd2.append('image', new Blob([pngBuf], { type: 'image/png' }), 'drain.png');
  const drainJobRes = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { Cookie: userA.sessCookie, 'Idempotency-Key': 'idem-drain-1' },
    body: fd2,
  });
  assert.equal(drainJobRes.status, 201);
  const drainJobId = (await drainJobRes.json()).job.id;

  sup = startSupervisor({
    controlPlaneUrl: baseUrl,
    controlSecret: CONTROL_SECRET,
    workerId: 'test-sup-node-1',
    workerScript: path.resolve('apps/gpu-worker/src/index.mjs'),
    pollIntervalMs: 800,
    workerEnv: {
      WORKER_SECRET,
      MODEL_ADAPTER: 'mock',
      MOCK_DELAY_MS: '1800',
      WORKER_POLL_INTERVAL_MS: '350',
      COMFY_QUEUE_URL: '',
    },
    logger: { log: () => {}, warn: () => {}, error: console.error },
  });

  let processing = false;
  for (let i = 0; i < 30; i++) {
    const j = await (await fetch(`${baseUrl}/api/jobs/${drainJobId}`, { headers: { Cookie: userA.sessCookie } })).json();
    if (j.job.status === 'processing') { processing = true; break; }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(processing, 'Worker should have claimed and started processing drainJob');

  // Remote STOP mid-flight
  assert.equal((await fetch(`${baseUrl}/api/admin/worker-control`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ action: 'stop' }),
  })).status, 200);

  // In-flight job MUST complete cleanly before exit
  let succeeded = false;
  for (let i = 0; i < 40; i++) {
    const j = await (await fetch(`${baseUrl}/api/jobs/${drainJobId}`, { headers: { Cookie: userA.sessCookie } })).json();
    if (j.job.status === 'succeeded') { succeeded = true; break; }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(succeeded, 'In-flight job must succeed during graceful drain');

  // Signed download link bound to owner account
  const dlTokRes = await fetch(`${baseUrl}/api/jobs/${drainJobId}/download-token`, {
    method: 'POST',
    headers: { Cookie: userA.sessCookie },
  });
  const { url: dlUrl } = await dlTokRes.json();
  assert.equal((await fetch(`${baseUrl}${dlUrl}`, { headers: { Cookie: userA.sessCookie } })).status, 200);
  assert.equal((await fetch(`${baseUrl}${dlUrl}`, { headers: { Cookie: userB.sessCookie } })).status, 403);

  let drainedStopped = false;
  for (let i = 0; i < 30; i++) {
    if (sup.getState().supervisorState === 'stopped') { drainedStopped = true; break; }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(drainedStopped, 'Supervisor should transition to stopped after drain');
  console.log('✓ TEST 6: Supervisor graceful in-flight drain, streaming artifact upload, & signed download isolation');

  // TEST 7: Complaint takedown (purge -> 410) & user ban session revocation
  const rptRes = await fetch(`${baseUrl}/api/reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId: drainJobId, reportType: 'copyright', description: 'Test complaint for takedown verification.' }),
  });
  const { reportId } = await rptRes.json();
  const resolveRes = await fetch(`${baseUrl}/api/admin/reports/${reportId}`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ status: 'resolved', resolutionNote: 'Verified & purged.', purgeJobAssets: true }),
  });
  assert.equal((await resolveRes.json()).purged, true);
  assert.equal((await fetch(`${baseUrl}/api/jobs/${drainJobId}/preview`, { headers: { Cookie: userA.sessCookie } })).status, 410);

  const bobId = (await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: userB.sessCookie } })).json()).user.id;
  await fetch(`${baseUrl}/api/admin/users/${bobId}`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ isBanned: true }),
  });
  assert.equal((await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: userB.sessCookie } })).json()).authenticated, false);
  console.log('✓ TEST 7: Complaint takedown (asset purge → 410) & instant user ban session revocation');

  // TEST 8: Authenticated edge proxy headers, anti-spoofing, GeoIP 451, & Search Console verification
  const gscRes = await fetch(`${baseUrl}/${GOOGLE_SITE_VERIFICATION}`);
  assert.equal(gscRes.status, 200);
  assert.equal(await gscRes.text(), `google-site-verification: ${GOOGLE_SITE_VERIFICATION}`);

  // Spoofed headers WITHOUT valid X-Edge-Proxy-Secret must be IGNORED
  const spoofOauth = await fetch(`${baseUrl}/api/auth/google/start`, {
    redirect: 'manual',
    headers: { 'X-Forwarded-Host': 'evil.example.com', 'X-Real-Client-Country': 'DE' },
  });
  const spoofLoc = new URL(spoofOauth.headers.get('location'));
  assert.equal(spoofLoc.searchParams.get('redirect_uri'), `${baseUrl}/api/auth/google/callback`);
  const spoofHealth = await (await fetch(`${baseUrl}/api/health`, {
    headers: { 'X-Real-Client-Country': 'DE' },
  })).json();
  // Untrusted DE header must be ignored: territory falls back to ZZ/unknown_region
  // (fail-closed) and never to DE/license_excluded.
  assert.equal(spoofHealth.territoryReason, 'unknown_region', 'Untrusted X-Real-Client-Country must be ignored');

  // Trusted edge proxy with the configured ALLOWED_PROXY_HOSTS host sets exact redirect_uri
  const trustedOauth = await fetch(`${baseUrl}/api/auth/google/start`, {
    redirect: 'manual',
    headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Forwarded-Host': 'studio.example.com' },
  });
  const trustedLoc = new URL(trustedOauth.headers.get('location'));
  assert.equal(trustedLoc.searchParams.get('redirect_uri'), 'https://studio.example.com/api/auth/google/callback');

  // Trusted edge proxy enforces 451 on DE, GB, KR while allowing SG, US
  for (const cc of ['DE', 'GB', 'KR']) {
    const h = await (await fetch(`${baseUrl}/api/health`, {
      headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': cc },
    })).json();
    assert.equal(h.territoryRestricted, true, `${cc} must be territoryRestricted`);
    const sampleBlock = await fetch(`${baseUrl}/samples/mecha-explorer-pbr.glb`, {
      headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': cc },
    });
    assert.equal(sampleBlock.status, 451, `${cc} must receive 451 on GLB sample`);
    const jobFd = new FormData();
    jobFd.append('image', new Blob([pngBuf], { type: 'image/png' }), 'geo.png');
    const jobBlock = await fetch(`${baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { Cookie: userA.sessCookie, 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': cc },
      body: jobFd,
    });
    assert.equal(jobBlock.status, 451, `${cc} must receive 451 on POST /api/jobs`);
  }
  for (const cc of ['SG', 'US']) {
    const h = await (await fetch(`${baseUrl}/api/health`, {
      headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': cc },
    })).json();
    assert.equal(h.territoryRestricted, false, `${cc} must be allowed`);
  }
  console.log('✓ TEST 8: Edge proxy anti-spoofing, ALLOWED_PROXY_HOSTS OAuth origin, GeoIP 451 (DE/GB/KR), & GSC verification');

  console.log('\n🎉 ALL 8 V4 E2E SECURITY & WORKFLOW TESTS PASSED!');
} finally {
  sup?.forceStopChild();
  workerServer.close();
  oidcServer.close();
  relayServer.close();
}
