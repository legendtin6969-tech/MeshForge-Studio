import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { getConfig } from '../packages/core/src/config.mjs';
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
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makePng(w = 128, h = 128, seed = 1) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * (w * 3 + 1) + 1 + x * 3;
    raw[o] = (x + seed * 31) % 256; raw[o + 1] = (y + seed * 17) % 256; raw[o + 2] = (seed * 73) % 256;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

function mergeCookies(res, existing = '') {
  const map = new Map();
  for (const part of existing.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf('='); if (eq > 0) map.set(part.slice(0, eq), part.slice(eq + 1));
  }
  for (const sc of res.headers.getSetCookie?.() || []) {
    const kv = sc.split(';')[0]; const eq = kv.indexOf('=');
    if (eq > 0) map.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
  }
  return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

test('Safety Gate: passcode, default-closed window, pre-queue moderation, fail-closed outage, output block, reports', async () => {
  const modBehavior = { mode: 'allow', outputMode: 'allow' };
  const modCalls = [];
  const mockMod = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const stage = req.headers['x-moderation-stage'] || 'input';
    modCalls.push({ stage, bytes: Buffer.concat(chunks).length });
    const mode = stage === 'output' ? modBehavior.outputMode : modBehavior.mode;
    if (mode === 'error') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ decision: 'error', reasonCode: 'MODERATION_UNAVAILABLE', message: 'Moderator down' }));
      return;
    }
    if (mode === 'reject_human') {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ decision: 'reject', category: 'real_human_photo', reasonCode: 'REAL_HUMAN_PHOTO_BLOCKED', message: 'Real human photos blocked.' }));
      return;
    }
    if (mode === 'reject_nsfw') {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ decision: 'reject', category: 'sexual_or_nsfw', reasonCode: 'CONTENT_POLICY_NSFW', message: 'NSFW blocked.' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ decision: 'allow', reasonCode: 'ALLOWED', policyRegion: 'sg_strict' }));
  });
  await new Promise((r) => mockMod.listen(0, '127.0.0.1', r));
  const modUrl = `http://127.0.0.1:${mockMod.address().port}`;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-safety-'));
  const config = getConfig({
    host: '127.0.0.1',
    port: 0,
    dataDir: path.join(tmp, 'data'),
    storageDir: path.join(tmp, 'storage'),
    previewAccessCode: 'TEST-PASS-2026',
    adminToken: 'adm-secret-test',
    workerSecret: 'wrk-secret-test',
    moderationUrl: modUrl,
    moderationRequired: true,
    defaultIntakeEnabled: false,
    policyRegion: 'sg_strict',
    maxImageDim: 4096,
  });

  const app = createControlPlaneApp(config);
  const { url } = await app.listen(0, '127.0.0.1');
  const worker = startGpuWorker({
    controlPlaneUrl: url,
    workerSecret: config.workerSecret,
    workerId: 'safety-test-worker',
    pollIntervalMs: 120,
    moderationUrl: modUrl,
    adapter: new MockAdapter({ delayMs: 60 }),
    logger: { log() {}, warn() {}, error() {} },
  });

  let cookie = '';
  const req = async (p, init = {}) => {
    const h = { ...(init.headers || {}) };
    if (cookie) h.Cookie = cookie;
    const res = await fetch(`${url}${p}`, { ...init, headers: h });
    cookie = mergeCookies(res, cookie);
    return res;
  };
  const upload = (buf, name = 'obj.png') => {
    const fd = new FormData();
    fd.append('image', new Blob([buf], { type: 'image/png' }), name);
    return req('/api/jobs', { method: 'POST', body: fd });
  };

  try {
    // 1. Access passcode gate blocks unauthenticated browser & API
    assert.equal((await fetch(`${url}/`)).status, 401);
    assert.equal((await fetch(`${url}/api/session`)).status, 401);
    assert.equal(
      (await fetch(`${url}/api/gate/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'wrong' }) })).status,
      401,
    );
    const unlock = await req('/api/gate/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'TEST-PASS-2026' }),
    });
    assert.equal(unlock.status, 200);

    // 2. Default testing window is CLOSED
    const closedHealth = await (await req('/api/health')).json();
    assert.equal(closedHealth.intakeEnabled, false);
    const closedJob = await upload(makePng(128, 128, 1));
    assert.equal(closedJob.status, 503);
    assert.equal((await closedJob.json()).code, 'INTAKE_CLOSED');

    // Open testing window via admin endpoint
    const openRes = await fetch(`${url}/api/admin/settings`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ intakeEnabled: true }),
    });
    assert.equal(openRes.status, 200);
    assert.equal((await openRes.json()).intakeEnabled, true);

    // 3. Reject real human photo BEFORE queue & BEFORE quota deduction
    modBehavior.mode = 'reject_human';
    const humanRes = await upload(makePng(128, 128, 2));
    assert.equal(humanRes.status, 422);
    assert.equal((await humanRes.json()).code, 'REAL_HUMAN_PHOTO_BLOCKED');
    assert.equal((await (await req('/api/session')).json()).freeRemaining, 3);
    assert.equal(fs.readdirSync(path.join(tmp, 'storage', 'jobs')).length, 0, 'Rejected file must NEVER be persisted');

    // 4. Fail-closed on moderation outage (503, 0 quota deducted, not queued)
    modBehavior.mode = 'error';
    const errRes = await upload(makePng(128, 128, 3));
    assert.equal(errRes.status, 503);
    assert.equal((await errRes.json()).code, 'MODERATION_UNAVAILABLE');
    assert.equal((await (await req('/api/session')).json()).freeRemaining, 3);
    assert.equal(fs.readdirSync(path.join(tmp, 'storage', 'jobs')).length, 0);

    // 5. Reject oversized / pixel-bomb PNG (> 4096 px) cleanly
    const fakeHeader = Buffer.alloc(100);
    Buffer.from([137,80,78,71,13,10,26,10]).copy(fakeHeader, 0);
    fakeHeader.writeUInt32BE(5000, 16);
    fakeHeader.writeUInt32BE(5000, 20);
    const bigRes = await upload(fakeHeader);
    assert.equal(bigRes.status, 400);
    assert.equal((await bigRes.json()).code, 'IMAGE_DIMENSIONS_TOO_LARGE');

    // 6. Output safety block discards generated GLB and refunds quota!
    modBehavior.mode = 'allow';
    modBehavior.outputMode = 'reject_nsfw';
    const outBlockSub = await upload(makePng(128, 128, 4));
    assert.equal(outBlockSub.status, 201);
    const outBlockJobId = (await outBlockSub.json()).job.id;
    let finalJob = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 120));
      const d = await (await req(`/api/jobs/${outBlockJobId}`)).json();
      if (['succeeded', 'failed', 'cancelled'].includes(d.job.status)) { finalJob = d.job; break; }
    }
    assert.equal(finalJob.status, 'failed');
    assert.equal(finalJob.errorCode, 'OUTPUT_MODERATION_BLOCKED');
    assert.equal((await (await req('/api/session')).json()).freeRemaining, 3, 'Output block must refund quota');

    // 7. Benign object passes both input & output moderation
    modBehavior.outputMode = 'allow';
    const okSub = await upload(makePng(128, 128, 5));
    assert.equal(okSub.status, 201);
    const okJobId = (await okSub.json()).job.id;
    let okFinal = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 120));
      const d = await (await req(`/api/jobs/${okJobId}`)).json();
      if (['succeeded', 'failed'].includes(d.job.status)) { okFinal = d.job; break; }
    }
    assert.equal(okFinal.status, 'succeeded');
    assert.ok(modCalls.some((c) => c.stage === 'input'));
    assert.ok(modCalls.some((c) => c.stage === 'output'));

    // 8. Copyright / abuse complaint submission + Admin visibility
    const rptRes = await req('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportType: 'copyright', description: 'Potential unauthorized asset test complaint', jobId: okJobId }),
    });
    assert.equal(rptRes.status, 201);
    const metrics = await (await fetch(`${url}/api/admin/metrics`, { headers: { Authorization: `Bearer ${config.adminToken}` } })).json();
    assert.equal(metrics.moderation.allow, 2);
    assert.equal(metrics.moderation.reject, 2); // human + oversized
    assert.equal(metrics.moderation.error, 1);
    assert.equal(metrics.reports.length, 1);
  } finally {
    worker.stop();
    await app.close();
    mockMod.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
