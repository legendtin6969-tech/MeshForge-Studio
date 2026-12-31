import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { getConfig } from '../packages/core/src/config.mjs';
import { parseGlbStats } from '../packages/core/src/glb-utils.mjs';
import { createControlPlaneApp } from '../apps/server/src/app.mjs';
import { startGpuWorker } from '../apps/gpu-worker/src/index.mjs';
import { MockAdapter } from '../apps/gpu-worker/src/adapters/mock.mjs';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeTestPng(width = 128, height = 128, seed = 1) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * stride + 1 + x * 3;
      raw[o] = (x * 2 + seed * 37) % 256;
      raw[o + 1] = (y * 2 + seed * 59) % 256;
      raw[o + 2] = (seed * 97 + x + y) % 256;
    }
  }
  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function extractCookie(res, existing = '') {
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  if (setCookies.length === 0) return existing;
  const map = new Map();
  for (const part of existing.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    if (eq > 0) map.set(part.slice(0, eq), part.slice(eq + 1));
  }
  for (const sc of setCookies) {
    const kv = sc.split(';')[0];
    const eq = kv.indexOf('=');
    if (eq > 0) map.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

class TestClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
  }

  async req(p, init = {}) {
    const headers = { ...(init.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await fetch(`${this.baseUrl}${p}`, { ...init, headers });
    this.cookie = extractCookie(res, this.cookie);
    return res;
  }

  async uploadImage(buf, { filename = 'test.png', mime = 'image/png', idempotencyKey } = {}) {
    const fd = new FormData();
    fd.append('image', new Blob([buf], { type: mime }), filename);
    const headers = {};
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    return this.req('/api/jobs', { method: 'POST', headers, body: fd });
  }

  async waitForJob(jobId, timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const res = await this.req(`/api/jobs/${jobId}`);
      assert.equal(res.status, 200);
      const data = await res.json();
      if (['succeeded', 'failed', 'cancelled', 'timed_out'].includes(data.job.status)) {
        return data.job;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Job ${jobId} did not finish in time`);
  }
}

test('MeshForge Studio full automated E2E compliance & security suite', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-e2e-'));
  const failFlag = { shouldFail: false };

  const config = getConfig({
    host: '127.0.0.1',
    port: 0,
    dataDir: path.join(tmpRoot, 'data'),
    storageDir: path.join(tmpRoot, 'storage'),
    sessionSecret: 'test-session-secret-0123456789abcdef',
    downloadTokenSecret: 'test-download-secret-0123456789abcdef',
    workerSecret: 'test-worker-secret-0123456789abcdef',
    adminToken: 'test-admin-token-secret',
    freeQuotaInitial: 3,
    downloadTokenTtlSeconds: 2,
    rateLimitJobsPerHour: 50,
    rateLimitPreviewOnlyPerHour: 10,
  });

  const app = createControlPlaneApp(config);
  const { url } = await app.listen(0, '127.0.0.1');

  const adapter = new MockAdapter({
    delayMs: 120,
    failIf: () => failFlag.shouldFail,
  });
  let worker = startGpuWorker({
    controlPlaneUrl: url,
    workerSecret: config.workerSecret,
    workerId: 'test-worker-01',
    pollIntervalMs: 120,
    heartbeatIntervalMs: 300,
    adapter,
    logger: { log() {}, warn() {}, error() {} },
  });

  const guestA = new TestClient(url);
  const guestB = new TestClient(url);

  try {
    // 1. Guest session issuance & initial 3 free credits
    const sesRes = await guestA.req('/api/session');
    assert.equal(sesRes.status, 200);
    const sesData = await sesRes.json();
    assert.equal(sesData.freeRemaining, 3);
    assert.match(sesData.recoveryCode, /^MF-/);

    // 2. Reject invalid upload (SVG / fake PNG)
    const badRes = await guestA.uploadImage(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><script>alert(1)</script></svg>'),
      {
        filename: 'evil.svg',
        mime: 'image/svg+xml',
      },
    );
    assert.equal(badRes.status, 400);
    const badJson = await badRes.json();
    assert.equal(badJson.code, 'UNSUPPORTED_IMAGE_FORMAT');

    // 3. Failed job does NOT deduct quota
    failFlag.shouldFail = true;
    const failSub = await guestA.uploadImage(makeTestPng(128, 128, 10), { idempotencyKey: 'fail-job-1' });
    assert.equal(failSub.status, 201);
    const failJobId = (await failSub.json()).job.id;
    const failedJob = await guestA.waitForJob(failJobId);
    assert.equal(failedJob.status, 'failed');
    const afterFailSes = await (await guestA.req('/api/session')).json();
    assert.equal(afterFailSes.freeRemaining, 3, 'Failed job must refund free quota back to 3');
    failFlag.shouldFail = false;

    // 4. Duplicate submission (Idempotency-Key & rapid same-hash) does NOT double-deduct
    const img1 = makeTestPng(128, 128, 1);
    const j1Res = await guestA.uploadImage(img1, { idempotencyKey: 'idem-same-1' });
    assert.equal(j1Res.status, 201);
    const j1Data = await j1Res.json();
    assert.equal(j1Data.deduplicated, false);
    assert.equal(j1Data.session.freeRemaining, 2);

    const j1DupKey = await guestA.uploadImage(img1, { idempotencyKey: 'idem-same-1' });
    assert.equal(j1DupKey.status, 200);
    const j1DupData = await j1DupKey.json();
    assert.equal(j1DupData.deduplicated, true);
    assert.equal(j1DupData.job.id, j1Data.job.id);
    assert.equal(j1DupData.session.freeRemaining, 2, 'Duplicate idempotency key must not double-deduct');

    const j1DupHash = await guestA.uploadImage(img1, { idempotencyKey: 'idem-different-key-same-img' });
    assert.equal(j1DupHash.status, 200);
    assert.equal((await j1DupHash.json()).deduplicated, true);

    const j1Done = await guestA.waitForJob(j1Data.job.id);
    assert.equal(j1Done.status, 'succeeded');
    assert.equal(j1Done.entitlement, 'unlocked');

    // Verify preview.glb is clay-only while full.glb has PBR textures
    const prevBuf1 = Buffer.from(await (await guestA.req(`/api/jobs/${j1Done.id}/preview`)).arrayBuffer());
    const prevStats1 = parseGlbStats(prevBuf1);
    assert.equal(prevStats1.hasPbrTextures, false, 'preview.glb must NOT contain PBR textures');

    const dlTokRes1 = await guestA.req(`/api/jobs/${j1Done.id}/download-token`, { method: 'POST' });
    assert.equal(dlTokRes1.status, 200);
    const dlTok1 = await dlTokRes1.json();
    const fullRes1 = await guestA.req(dlTok1.url);
    assert.equal(fullRes1.status, 200);
    const fullBuf1 = Buffer.from(await fullRes1.arrayBuffer());
    const fullStats1 = parseGlbStats(fullBuf1);
    assert.equal(fullStats1.hasPbrTextures, true, 'full.glb MUST contain PBR textures');

    // 5. Cross-session unauthorized access blocked (403)
    await guestB.req('/api/session');
    assert.equal((await guestB.req(`/api/jobs/${j1Done.id}`)).status, 403);
    assert.equal((await guestB.req(`/api/jobs/${j1Done.id}/preview`)).status, 403);
    assert.equal((await guestB.req(`/api/jobs/${j1Done.id}/download-token`, { method: 'POST' })).status, 403);
    assert.equal((await guestB.req(dlTok1.url)).status, 403, 'Forwarded download token must be rejected for other session');

    // 6. Use remaining 2 free credits (2 -> 1 -> 0)
    const j2 = await (await guestA.uploadImage(makeTestPng(128, 128, 2))).json();
    assert.equal(j2.session.freeRemaining, 1);
    await guestA.waitForJob(j2.job.id);

    const j3 = await (await guestA.uploadImage(makeTestPng(128, 128, 3))).json();
    assert.equal(j3.session.freeRemaining, 0);
    await guestA.waitForJob(j3.job.id);

    // 7. 4th generation at 0 free credits creates locked preview-only job
    const j4Res = await guestA.uploadImage(makeTestPng(128, 128, 4));
    assert.equal(j4Res.status, 201);
    const j4Created = await j4Res.json();
    assert.equal(j4Created.job.entitlement, 'locked');
    assert.equal(j4Created.job.quotaSource, 'preview_only');
    const j4Done = await guestA.waitForJob(j4Created.job.id);
    assert.equal(j4Done.status, 'succeeded');
    assert.equal(j4Done.entitlement, 'locked');

    // Locked job: preview works (clay-only), full download & full-view return 402
    assert.equal((await guestA.req(`/api/jobs/${j4Done.id}/preview`)).status, 200);
    assert.equal((await guestA.req(`/api/jobs/${j4Done.id}/full-view`)).status, 402);
    assert.equal((await guestA.req(`/api/jobs/${j4Done.id}/download-token`, { method: 'POST' })).status, 402);

    // 8. Mainnet payment attempt MUST be hard-rejected
    const mainnetRes = await guestA.req('/api/payments/intents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sku: 'single_unlock', jobId: j4Done.id, chainId: '0x1' }),
    });
    assert.equal(mainnetRes.status, 400);
    assert.equal((await mainnetRes.json()).code, 'MAINNET_FORBIDDEN');

    // 9. Failed testnet payment keeps job locked
    const intentRes = await guestA.req('/api/payments/intents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sku: 'single_unlock', jobId: j4Done.id, chainId: '0xaa36a7' }),
    });
    assert.equal(intentRes.status, 201);
    const intent = (await intentRes.json()).intent;

    const failPayRes = await guestA.req('/api/payments/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intentId: intent.id, failed: true, errorCode: 'USER_REJECTED' }),
    });
    assert.equal(failPayRes.status, 400);
    assert.equal((await guestA.req(`/api/jobs/${j4Done.id}/download-token`, { method: 'POST' })).status, 402);

    // 10. Valid testnet payment unlocks j4 and allows signed download; tx replay blocked
    const intent2 = (
      await (
        await guestA.req('/api/payments/intents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sku: 'single_unlock', jobId: j4Done.id, chainId: '0xaa36a7' }),
        })
      ).json()
    ).intent;
    const txHash = '0x' + 'ab'.repeat(32);
    const wallet = '0x' + '12'.repeat(20);
    const okPayRes = await guestA.req('/api/payments/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intentId: intent2.id, txHash, walletAddress: wallet, chainId: '0xaa36a7', simulated: true }),
    });
    assert.equal(okPayRes.status, 200);
    assert.equal((await okPayRes.json()).verified, true);

    const dlTok4 = await (await guestA.req(`/api/jobs/${j4Done.id}/download-token`, { method: 'POST' })).json();
    assert.equal((await guestA.req(dlTok4.url)).status, 200);

    // Wait for short-lived token expiry (TTL=2s)
    await new Promise((r) => setTimeout(r, 2200));
    assert.equal((await guestA.req(dlTok4.url)).status, 401, 'Expired download token must be rejected');

    // Replay same txHash on a new intent must fail (409)
    const intent3 = (
      await (
        await guestA.req('/api/payments/intents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sku: 'credit_pack_5', chainId: '0xaa36a7' }),
        })
      ).json()
    ).intent;
    const replayRes = await guestA.req('/api/payments/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intentId: intent3.id, txHash, walletAddress: wallet, chainId: '0xaa36a7', simulated: true }),
    });
    assert.equal(replayRes.status, 409);

    // 11. Recovery by code and wallet address
    const guestC = new TestClient(url);
    const recRes = await guestC.req('/api/session/recover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletAddress: wallet }),
    });
    assert.equal(recRes.status, 200);
    assert.equal((await recRes.json()).sessionId, sesData.sessionId);

    // 12. Worker offline queueing, cancel refund, and restart recovery
    worker.stop();
    const cancelRes = await guestB.uploadImage(makeTestPng(128, 128, 20));
    assert.equal(cancelRes.status, 201);
    const cancelJob = (await cancelRes.json()).job;
    assert.equal(cancelJob.status, 'queued');
    const cancelled = await guestB.req(`/api/jobs/${cancelJob.id}/cancel`, { method: 'POST' });
    assert.equal(cancelled.status, 200);
    assert.equal((await cancelled.json()).session.freeRemaining, 3, 'Cancelling queued job must refund quota');

    // Queue while offline, then restart worker and verify recovery
    const offlineSub = await guestB.uploadImage(makeTestPng(128, 128, 21));
    const offlineJobId = (await offlineSub.json()).job.id;
    worker = startGpuWorker({
      controlPlaneUrl: url,
      workerSecret: config.workerSecret,
      workerId: 'test-worker-02',
      pollIntervalMs: 120,
      adapter,
      logger: { log() {}, warn() {}, error() {} },
    });
    const recoveredJob = await guestB.waitForJob(offlineJobId);
    assert.equal(recoveredJob.status, 'succeeded');

    // 13. Admin auth & zero private image leakage
    assert.equal((await fetch(`${url}/api/admin/metrics`)).status, 401);
    const adminRes = await fetch(`${url}/api/admin/metrics`, {
      headers: { Authorization: `Bearer ${config.adminToken}` },
    });
    assert.equal(adminRes.status, 200);
    const metrics = await adminRes.json();
    assert.ok(metrics.counts.succeeded >= 5);
    assert.equal(metrics.counts.failed, 1);
    assert.equal(metrics.counts.cancelled, 1);
    const serialized = JSON.stringify(metrics);
    assert.ok(!serialized.includes('input_sha256'));
    assert.ok(!serialized.includes('evil.svg'));
    assert.ok(!serialized.includes('test.png'));
  } finally {
    worker.stop();
    await app.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
