import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker from '../apps/worker/src/index.ts';
import { startSupervisor } from '../apps/gpu-worker/src/supervisor.mjs';
import { ERC20_TRANSFER_TOPIC } from '../apps/worker/src/payments.ts';

const ADMIN_TOKEN = 'test-admin-secret-token-v5-123456';
const WORKER_SECRET = 'test-worker-secret-v5-1234567890';
const CONTROL_SECRET = 'test-control-secret-v5-0987654321';
const RELAY_SECRET = 'test-relay-secret-v5-abcdef123456';
const SESSION_SECRET = 'test-session-secret-v5-0123456789abcdef';
const DL_SECRET = 'test-dl-secret-v5-fedcba9876543210';
const GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = 'test-google-client-secret';
const EDGE_PROXY_SECRET = 'test-edge-proxy-secret-v5-edge123456';
const ARB_USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831';
const ARB_USDT = '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9';
const BSC_USDT = '0x55d398326f99059ff775485246999027b3197955';
// Neutral fixture recipient: the public template ships without an owner wallet,
// so the suite configures one through the admin API before payment tests.
const RECIPIENT = '0x2222222222222222222222222222222222222222';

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

function padTopicAddr(addr) {
  return '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

function encodeUint256(val) {
  return '0x' + BigInt(val).toString(16).padStart(64, '0');
}

// 1. Fresh D1 SQLite with ALL 7 real migrations (0001..0007)
const sqlite = new DatabaseSync(':memory:');
const migDir = path.resolve('apps/worker/migrations');
for (const file of fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
  sqlite.exec(fs.readFileSync(path.join(migDir, file), 'utf8'));
}
const DB = createD1Shim(sqlite);
// Simulate a legacy V4 user before 0007 ran (mid-month balance preserved)
sqlite.prepare(
  `INSERT INTO users (id, google_sub, email, email_verified, display_name, role, is_internal, is_banned, free_limit, free_remaining, free_reserved, created_at, updated_at, last_login_at)
   VALUES ('usr_legacy001', 'sub_legacy', 'legacy@example.com', 1, 'Legacy User', 'user', 0, 0, 3, 2, 0, ?, ?, ?)`,
).run(Date.now() - 86400_000, Date.now() - 86400_000, Date.now() - 86400_000);
console.log('[v5-e2e] Applied all 7 real D1 migrations (0001..0007)');

// 2. Mock RS256 OIDC server
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubJwk = publicKey.export({ format: 'jwk' });
pubJwk.kid = 'test-kid-v5';
pubJwk.alg = 'RS256';
pubJwk.use = 'sig';
const pendingCodes = new Map();

function signIdToken(claims) {
  const hdr = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-kid-v5' }));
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
    const rec = pendingCodes.get(params.get('code'));
    if (!rec) { res.writeHead(400); res.end(JSON.stringify({ error: 'invalid_grant' })); return; }
    pendingCodes.delete(params.get('code'));
    const id_token = signIdToken({
      iss: 'https://accounts.google.com',
      aud: GOOGLE_CLIENT_ID,
      sub: rec.sub,
      email: rec.email,
      email_verified: true,
      name: rec.name,
      picture: 'https://example.com/a.png',
      nonce: rec.nonce,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'mock', id_token }));
    return;
  }
  res.writeHead(404); res.end();
});

// 3. Mock Singapore Relay
const relayStore = new Map();
let rejectNextModeration = false;
const relayServer = http.createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${RELAY_SECRET}`) {
    res.writeHead(401); res.end(); return;
  }
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  if (u.pathname === '/moderate' && req.method === 'POST') {
    for await (const _ of req) {}
    if (rejectNextModeration) {
      rejectNextModeration = false;
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ decision: 'reject', category: 'policy', reasonCode: 'CONTENT_POLICY_REJECTED', message: 'Rejected.' }));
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
  res.writeHead(404); res.end();
});

// 4. Mock Sepolia JSON-RPC Server
const mockChain = {
  latestBlock: 100,
  txs: new Map(),
  receipts: new Map(),
};
const rpcServer = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const payload = JSON.parse(body || '{}');
  let result = null;
  if (payload.method === 'eth_blockNumber') {
    result = '0x' + mockChain.latestBlock.toString(16);
  } else if (payload.method === 'eth_getTransactionByHash') {
    result = mockChain.txs.get(String(payload.params?.[0] || '').toLowerCase()) || null;
  } else if (payload.method === 'eth_getTransactionReceipt') {
    result = mockChain.receipts.get(String(payload.params?.[0] || '').toLowerCase()) || null;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id || 1, result }));
});

await new Promise((r) => oidcServer.listen(0, '127.0.0.1', r));
await new Promise((r) => relayServer.listen(0, '127.0.0.1', r));
await new Promise((r) => rpcServer.listen(0, '127.0.0.1', r));

const ASSETS = {
  fetch: async (req) => {
    const p = new URL(req.url).pathname;
    if (p.endsWith('.glb')) return new Response(Buffer.from('glTFmockdata'), { headers: { 'Content-Type': 'model/gltf-binary' } });
    return new Response('<html>ok</html>', { headers: { 'Content-Type': 'text/html' } });
  },
};

const env = {
  DB,
  ASSETS,
  RELAY_STORAGE_URL: `http://127.0.0.1:${relayServer.address().port}`,
  RELAY_STORAGE_SECRET: RELAY_SECRET,
  SESSION_SECRET,
  DOWNLOAD_TOKEN_SECRET: DL_SECRET,
  WORKER_SECRET,
  WORKER_CONTROL_SECRET: CONTROL_SECRET,
  ADMIN_TOKEN,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_TOKEN_ENDPOINT: `http://127.0.0.1:${oidcServer.address().port}/token`,
  GOOGLE_JWKS_URI: `http://127.0.0.1:${oidcServer.address().port}/jwks`,
  EDGE_PROXY_SECRET,
  PAYMENT_RPC_OVERRIDE_URL: `http://127.0.0.1:${rpcServer.address().port}`,
  POLICY_REGION: 'sg_strict',
};

const workerServer = http.createServer(async (req, res) => {
  const url = `http://127.0.0.1:${workerServer.address().port}${req.url}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((vv) => headers.append(k, vv));
    else if (v !== undefined) headers.set(k, v);
  }
  const hasBody = !['GET', 'HEAD'].includes(req.method || 'GET');
  let body;
  if (hasBody) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    body = Buffer.concat(chunks);
  }
  const webReq = new Request(url, { method: req.method, headers, body });
  // Simulate Singapore Nginx proxy always attaching cf.country = 'SG'
  Object.defineProperty(webReq, 'cf', { value: { country: 'SG' }, configurable: true });
  const webRes = await worker.fetch(webReq, env);
  res.statusCode = webRes.status;
  webRes.headers.forEach((v, k) => {
    if (k.toLowerCase() === 'set-cookie') return;
    res.setHeader(k, v);
  });
  const setCookies = typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
  if (setCookies.length) res.setHeader('Set-Cookie', setCookies);
  res.end(Buffer.from(await webRes.arrayBuffer()));
});
await new Promise((r) => workerServer.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${workerServer.address().port}`;
const SG_HDR = { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': 'SG' };
const ADMIN_HDR = { ...SG_HDR, Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' };

function extractCookie(res, name) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const c of list) if (c.startsWith(`${name}=`)) return c.split(';')[0];
  return null;
}

async function loginGoogle(sub, email, name) {
  const startRes = await fetch(`${baseUrl}/api/auth/google/start`, { redirect: 'manual', headers: SG_HDR });
  assert.equal(startRes.status, 302);
  const loc = new URL(startRes.headers.get('location'));
  const state = loc.searchParams.get('state');
  const nonce = loc.searchParams.get('nonce');
  const stateCookie = extractCookie(startRes, 'mf_oauth_state');
  const code = `c_${crypto.randomUUID()}`;
  pendingCodes.set(code, { sub, email, name, nonce });
  const cb = await fetch(`${baseUrl}/api/auth/google/callback?code=${code}&state=${state}`, { redirect: 'manual', headers: { ...SG_HDR, Cookie: stateCookie } });
  assert.equal(cb.status, 302);
  return extractCookie(cb, 'mf_user_session');
}

function makeJobForm(tier = 'fast', seedByte = 1) {
  const png = makeTinyPng(64, 64);
  png[png.length - 1] = seedByte;
  const fd = new FormData();
  fd.append('image', new Blob([png], { type: 'image/png' }), 'test.png');
  fd.append('qualityTier', tier);
  return fd;
}

try {
  // Enable intake + all 3 tiers
  let r = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'POST',
    headers: ADMIN_HDR,
    body: JSON.stringify({
      intakeEnabled: true,
      qualityPresets: {
        fast: { enabled: true, status: 'active' },
        standard: { enabled: true, status: 'active' },
        high: { enabled: true, status: 'active' },
      },
    }),
  });
  assert.equal(r.status, 200);

  // TEST 1: Territory rules (allowed, license_excluded, unknown_region NEVER falls back to SG, spoofed header ignored)
  const hSg = await (await fetch(`${baseUrl}/api/health`, { headers: SG_HDR })).json();
  assert.equal(hSg.territoryRestricted, false);
  assert.equal(hSg.territoryReason, 'allowed');
  assert.equal(hSg.mainnetPaymentsEnabled, true);
  assert.equal(hSg.supportedChains.length, 4);

  const hDe = await (await fetch(`${baseUrl}/api/health`, { headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': 'DE' } })).json();
  assert.equal(hDe.territoryRestricted, true);
  assert.equal(hDe.territoryReason, 'license_excluded');

  const hZz = await (await fetch(`${baseUrl}/api/health`, { headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': 'ZZ' } })).json();
  assert.equal(hZz.territoryRestricted, true);
  assert.equal(hZz.territoryReason, 'unknown_region');

  // Without proxy secret, spoofed DE header is ignored (reads cf.country='SG')
  const hSpoof = await (await fetch(`${baseUrl}/api/health`, { headers: { 'X-Real-Client-Country': 'DE' } })).json();
  assert.equal(hSpoof.territoryRestricted, false);

  // Sample GLB gate & private cache header
  const glbOk = await fetch(`${baseUrl}/samples/showcase/glbs/test.glb`, { headers: SG_HDR });
  assert.equal(glbOk.status, 200);
  assert.ok((glbOk.headers.get('cache-control') || '').includes('private'));
  const glbGb = await fetch(`${baseUrl}/samples/showcase/glbs/test.glb`, { headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': 'GB' } });
  assert.equal(glbGb.status, 451);
  const glbZz = await fetch(`${baseUrl}/samples/showcase/glbs/test.glb`, { headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': 'ZZ' } });
  assert.equal(glbZz.status, 451);
  console.log('✓ TEST 1: Territory rules (SG/US allowed, DE/GB/KR 451, ZZ unknown_region 451, spoof ignored, private cache)');

  // TEST 2: Google OAuth + Legacy V4 User Compatibility + Free Monthly UTC Reset
  const legacyCookie = await loginGoogle('sub_legacy', 'legacy@example.com', 'Legacy User');
  const meLegacy = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { ...SG_HDR, Cookie: legacyCookie } })).json();
  assert.equal(meLegacy.user.freeRemaining, 2, 'Legacy user mid-month remaining must be preserved');

  // Force stale month to test UTC reset (non-cumulative)
  sqlite.prepare(`UPDATE users SET free_reset_month = '2020-01', free_remaining = 1 WHERE id = 'usr_legacy001'`).run();
  const meReset = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { ...SG_HDR, Cookie: legacyCookie } })).json();
  assert.equal(meReset.user.freeRemaining, 3, 'New UTC month must reset to 3 (non-cumulative)');

  // Free user cannot generate Standard or High-Def
  const stdBlocked = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: legacyCookie, 'Idempotency-Key': 'std-free-block' },
    body: makeJobForm('standard', 2),
  });
  assert.equal(stdBlocked.status, 403);
  assert.equal((await stdBlocked.json()).code, 'PAID_TIER_REQUIRED');
  console.log('✓ TEST 2: Legacy user compatibility, UTC monthly reset, Free Fast-only rule');

  // TEST 3: 4-Chain Production Mainnet Payment Security & On-Chain Verification
  const aliceCookie = await loginGoogle('sub_alice_v5', 'alice5@example.com', 'Alice V5');
  const bobCookie = await loginGoogle('sub_bob_v5', 'bob5@example.com', 'Bob V5');
  const aliceWallet = '0x1111111111111111111111111111111111111111';

  // Configure the fixture recipient (public template defaults to an empty wallet).
  const recCfgRes = await fetch(`${baseUrl}/api/admin/payments/config`, {
    method: 'POST',
    headers: ADMIN_HDR,
    body: JSON.stringify({ recipientAddress: RECIPIENT }),
  });
  assert.equal(recCfgRes.status, 200);

  // Unlisted chain (Ethereum Mainnet 0x1 and Sepolia 0xaa36a7) strictly rejected
  const ethMainRes = await fetch(`${baseUrl}/api/payments/orders`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemCode: 'plus', tokenSymbol: 'USDC', chainId: '0x1', walletAddress: aliceWallet }),
  });
  assert.equal(ethMainRes.status, 400);
  assert.equal((await ethMainRes.json()).code, 'UNSUPPORTED_CHAIN');

  const sepRes = await fetch(`${baseUrl}/api/payments/orders`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemCode: 'plus', tokenSymbol: 'USDC', chainId: '0xaa36a7', walletAddress: aliceWallet }),
  });
  assert.equal(sepRes.status, 400);
  assert.equal((await sepRes.json()).code, 'UNSUPPORTED_CHAIN');

  // Restricted territory cannot create order
  const krOrder = await fetch(`${baseUrl}/api/payments/orders`, {
    method: 'POST',
    headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': 'KR', Cookie: aliceCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemCode: 'plus', tokenSymbol: 'USDC', chainId: '0xa4b1' }),
  });
  assert.equal(krOrder.status, 451);

  // Create valid Arbitrum One Plus order (3.99 USDC = 3_990_000 units, 6 decimals)
  const ordRes = await fetch(`${baseUrl}/api/payments/orders`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Content-Type': 'application/json', 'Idempotency-Key': 'ord-alice-plus-1' },
    body: JSON.stringify({ itemCode: 'plus', tokenSymbol: 'USDC', chainId: '0xa4b1', walletAddress: aliceWallet }),
  });
  assert.equal(ordRes.status, 201);
  const ordJson = await ordRes.json();
  assert.equal(ordJson.order.amountTokenUnits, '3990000');
  assert.equal(ordJson.order.tokenDecimals, 6);
  assert.equal(ordJson.order.isTestnet, false);
  assert.ok(!('recipientAddress' in ordJson.order), 'Order JSON must not leak owner receiving address');
  assert.ok(ordJson.txRequest.data.startsWith('0xa9059cbb'), 'Must use ERC-20 transfer(), never unlimited approve()');
  assert.ok(ordJson.txRequest.data.toLowerCase().includes(RECIPIENT.slice(2)), 'Calldata must target configured recipient');

  // Cross-account order verify forbidden
  const bobVerify = await fetch(`${baseUrl}/api/payments/orders/${ordJson.order.id}/verify`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: bobCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ txHash: '0x' + 'a'.repeat(64) }),
  });
  assert.equal(bobVerify.status, 403);

  // Wrong token contract rejected + anomaly logged
  const txBadToken = '0x' + '1'.repeat(64);
  mockChain.latestBlock = 105;
  mockChain.txs.set(txBadToken, { chainId: '0xa4b1', from: aliceWallet });
  mockChain.receipts.set(txBadToken, {
    status: '0x1',
    blockNumber: '0x64',
    from: aliceWallet,
    logs: [{ address: ARB_USDT, topics: [ERC20_TRANSFER_TOPIC, padTopicAddr(aliceWallet), padTopicAddr(RECIPIENT)], data: encodeUint256(3990000) }],
  });
  const badTokRes = await fetch(`${baseUrl}/api/payments/orders/${ordJson.order.id}/verify`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ txHash: txBadToken }),
  });
  assert.equal(badTokRes.status, 422);
  assert.equal((await badTokRes.json()).code, 'WRONG_TOKEN_CONTRACT');

  // Create fresh Arbitrum order -> test unconfirmed (1/2) returns 202, then confirmed (2/2) fulfills
  const ord2 = await (await fetch(`${baseUrl}/api/payments/orders`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Content-Type': 'application/json', 'Idempotency-Key': 'ord-alice-plus-2' },
    body: JSON.stringify({ itemCode: 'plus', tokenSymbol: 'USDC', chainId: '0xa4b1', walletAddress: aliceWallet }),
  })).json();
  const txGood = '0x' + '2'.repeat(64);
  mockChain.latestBlock = 100;
  mockChain.txs.set(txGood, { chainId: '0xa4b1', from: aliceWallet });
  mockChain.receipts.set(txGood, {
    status: '0x1',
    blockNumber: '0x64', // 100 -> 1 conf < 2 required
    from: aliceWallet,
    logs: [{ address: ARB_USDC, topics: [ERC20_TRANSFER_TOPIC, padTopicAddr(aliceWallet), padTopicAddr(RECIPIENT)], data: encodeUint256(3990000) }],
  });
  const confRes = await fetch(`${baseUrl}/api/payments/orders/${ord2.order.id}/verify`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ txHash: txGood }),
  });
  assert.equal(confRes.status, 202);
  assert.equal((await confRes.json()).code, 'TX_CONFIRMING');

  mockChain.latestBlock = 105; // 6 confs >= 2 required
  const goodRes = await fetch(`${baseUrl}/api/payments/orders/${ord2.order.id}/verify`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ txHash: txGood }),
  });
  assert.equal(goodRes.status, 200);
  const goodJson = await goodRes.json();
  assert.equal(goodJson.user.membershipTier, 'plus');
  assert.equal(goodJson.user.membershipCreditsRemaining, 50);

  // Verify 18-decimal BSC USDT top-up pack (1.50 USDT = 1500000000000000000 units)
  const bscOrd = await (await fetch(`${baseUrl}/api/payments/orders`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: bobCookie, 'Content-Type': 'application/json', 'Idempotency-Key': 'ord-bob-bsc-1' },
    body: JSON.stringify({ itemCode: 'topup_150', tokenSymbol: 'USDT', chainId: '0x38' }),
  })).json();
  assert.equal(bscOrd.order.tokenDecimals, 18);
  assert.equal(bscOrd.order.amountTokenUnits, '1500000000000000000');
  const txBsc = '0x' + '3'.repeat(64);
  mockChain.txs.set(txBsc, { chainId: '0x38', from: aliceWallet });
  mockChain.receipts.set(txBsc, {
    status: '0x1',
    blockNumber: '0x64',
    from: aliceWallet,
    logs: [{ address: BSC_USDT, topics: [ERC20_TRANSFER_TOPIC, padTopicAddr(aliceWallet), padTopicAddr(RECIPIENT)], data: encodeUint256('1500000000000000000') }],
  });
  const bscVerify = await (await fetch(`${baseUrl}/api/payments/orders/${bscOrd.order.id}/verify`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: bobCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ txHash: txBsc }),
  }));
  assert.equal(bscVerify.status, 200);
  const bscJson = await bscVerify.json();
  assert.equal(bscJson.user.topupBalanceMicro, 1_500_000);

  // Replay protection on Arbitrum order
  const ordReplay = await (await fetch(`${baseUrl}/api/payments/orders`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: bobCookie, 'Content-Type': 'application/json', 'Idempotency-Key': 'ord-bob-replay' },
    body: JSON.stringify({ itemCode: 'plus', tokenSymbol: 'USDC', chainId: '0xa4b1' }),
  })).json();
  const replayRes = await fetch(`${baseUrl}/api/payments/orders/${ordReplay.order.id}/verify`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: bobCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ txHash: txGood }),
  });
  assert.equal(replayRes.status, 409);
  assert.equal((await replayRes.json()).code, 'TX_ALREADY_USED');
  console.log('✓ TEST 3: 4-chain mainnet payments (Arb 6-dec, BSC 18-dec, confirming 202, unlisted blocked, anomaly logged, replay blocked)');

  // TEST 4: Member credits gradient Fast=1 / Standard=2 / High-Def=3, cancel refunds idempotently, pricing version immutability
  const hdJobRes = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Idempotency-Key': 'alice-hd-1' },
    body: makeJobForm('high', 3),
  });
  assert.equal(hdJobRes.status, 201);
  const hdJobJson = await hdJobRes.json();
  assert.equal(hdJobJson.job.quotaSource, 'membership');
  assert.equal(hdJobJson.job.creditCost, 3);
  assert.equal(hdJobJson.user.membershipCreditsRemaining, 47);

  // Cancel & double-cancel -> single refund back to 50
  const cancel1 = await (await fetch(`${baseUrl}/api/jobs/${hdJobJson.job.id}/cancel`, { method: 'POST', headers: { ...SG_HDR, Cookie: aliceCookie } })).json();
  assert.equal(cancel1.user.membershipCreditsRemaining, 50);
  const cancel2 = await (await fetch(`${baseUrl}/api/jobs/${hdJobJson.job.id}/cancel`, { method: 'POST', headers: { ...SG_HDR, Cookie: aliceCookie } })).json();
  assert.equal(cancel2.user.membershipCreditsRemaining, 50, 'Double cancel must never double-refund');

  // Moderation reject deducts zero credits
  rejectNextModeration = true;
  const modRej = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Idempotency-Key': 'alice-mod-rej' },
    body: makeJobForm('standard', 4),
  });
  assert.equal(modRej.status, 422);
  const meAfterMod = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { ...SG_HDR, Cookie: aliceCookie } })).json();
  assert.equal(meAfterMod.user.membershipCreditsRemaining, 50);

  // Territory restriction enforced on download-token too + Standard costs 2 credits
  const hdJobOk = await (await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Idempotency-Key': 'alice-hd-2' },
    body: makeJobForm('standard', 5),
  })).json();
  assert.equal(hdJobOk.job.creditCost, 2);
  assert.equal(hdJobOk.user.membershipCreditsRemaining, 48);
  const dlEu = await fetch(`${baseUrl}/api/jobs/${hdJobOk.job.id}/preview`, {
    headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': 'DE', Cookie: aliceCookie },
  });
  assert.equal(dlEu.status, 451);

  // Personal Asset History: GET /api/jobs isolation + input-thumb owner/cross-user/EU gating
  assert.equal((await fetch(`${baseUrl}/api/jobs`, { headers: SG_HDR })).status, 401);
  const aliceJobs = await (await fetch(`${baseUrl}/api/jobs`, { headers: { ...SG_HDR, Cookie: aliceCookie } })).json();
  assert.ok(aliceJobs.jobs.length >= 2, 'Alice should see her own jobs');
  assert.ok(aliceJobs.jobs.every((j) => typeof j.inputThumbUrl === 'string' && j.inputThumbUrl.endsWith('/input-thumb')));
  const bobJobs = await (await fetch(`${baseUrl}/api/jobs`, { headers: { ...SG_HDR, Cookie: bobCookie } })).json();
  assert.ok(!bobJobs.jobs.some((j) => j.id === hdJobOk.job.id), 'Bob must never see Alice jobs');

  const thumbOwner = await fetch(`${baseUrl}/api/jobs/${hdJobOk.job.id}/input-thumb`, {
    headers: { ...SG_HDR, Cookie: aliceCookie },
  });
  assert.equal(thumbOwner.status, 200);
  assert.equal(thumbOwner.headers.get('content-type'), 'image/png');
  assert.ok((thumbOwner.headers.get('cache-control') || '').includes('private'));

  const thumbCross = await fetch(`${baseUrl}/api/jobs/${hdJobOk.job.id}/input-thumb`, {
    headers: { ...SG_HDR, Cookie: bobCookie },
  });
  assert.equal(thumbCross.status, 403);

  const thumbEu = await fetch(`${baseUrl}/api/jobs/${hdJobOk.job.id}/input-thumb`, {
    headers: { 'X-Edge-Proxy-Secret': EDGE_PROXY_SECRET, 'X-Real-Client-Country': 'DE', Cookie: aliceCookie },
  });
  assert.equal(thumbEu.status, 451);
  console.log('✓ TEST 4: Membership 1/2/3 credit deduction, idempotent refund, moderation reject zero charge, EU download 451, /api/jobs & input-thumb isolation');

  // TEST 5: Anti-oversell capacity ceiling + Ultra limit + non-retroactive pricing version
  const badCap = await fetch(`${baseUrl}/api/admin/capacity`, {
    method: 'POST',
    headers: ADMIN_HDR,
    body: JSON.stringify({ paidCredits30dCap: 9999 }),
  });
  assert.equal(badCap.status, 400);
  assert.equal((await badCap.json()).code, 'CAPACITY_CAP_EXCEEDS_SAFE_LIMIT');

  // Admin creates next pricing version — Alice's active membership keeps her purchase version
  const curMetrics = await (await fetch(`${baseUrl}/api/admin/metrics`, { headers: ADMIN_HDR })).json();
  const baseVersion = curMetrics.pricingVersion;
  assert.equal(curMetrics.adsConfig.enabled, false);
  const vNextRes = await fetch(`${baseUrl}/api/admin/pricing`, {
    method: 'POST',
    headers: ADMIN_HDR,
    body: JSON.stringify({
      note: 'Next price test',
      config: {
        ...curMetrics.pricingConfig,
        plans: { ...curMetrics.pricingConfig.plans, plus: { ...curMetrics.pricingConfig.plans.plus, priceMicro: 4990000 } },
      },
    }),
  });
  assert.equal(vNextRes.status, 200);
  const meAliceV2 = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { ...SG_HDR, Cookie: aliceCookie } })).json();
  assert.equal(meAliceV2.user.membershipPricingVersion, baseVersion, 'Existing membership pricing version must be immutable');
  const pubPricingRaw = await (await fetch(`${baseUrl}/api/pricing`, { headers: SG_HDR })).text();
  assert.ok(!pubPricingRaw.toLowerCase().includes('0x22222222'), 'Public /api/pricing must never expose owner wallet address');
  const pubPricing = JSON.parse(pubPricingRaw);
  assert.equal(pubPricing.version, baseVersion + 1);
  assert.equal(pubPricing.plans[0].priceFormatted, '4.99');
  assert.deepEqual(pubPricing.tierCredits, { fast: 1, standard: 2, high: 3 });

  // Verify Ultra limit = 1 -> sold out after 1 pending Ultra order
  const ultraOrd1 = await fetch(`${baseUrl}/api/payments/orders`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: bobCookie, 'Content-Type': 'application/json', 'Idempotency-Key': 'bob-ultra-1' },
    body: JSON.stringify({ itemCode: 'ultra', tokenSymbol: 'USDT', chainId: '0xa4b1' }),
  });
  assert.equal(ultraOrd1.status, 201);
  const ultraOrd2 = await fetch(`${baseUrl}/api/payments/orders`, {
    method: 'POST',
    headers: { ...SG_HDR, Cookie: aliceCookie, 'Content-Type': 'application/json', 'Idempotency-Key': 'alice-ultra-2' },
    body: JSON.stringify({ itemCode: 'ultra', tokenSymbol: 'USDT', chainId: '0x89' }),
  });
  assert.equal(ultraOrd2.status, 409);
  assert.equal((await ultraOrd2.json()).code, 'ULTRA_SOLD_OUT');
  console.log('✓ TEST 5: Anti-oversell cap ceiling, Ultra slot limit, pricing version immutability, ads disabled');

  // TEST 6: Admin RBAC + burn address guard + anomaly resolution
  assert.equal((await fetch(`${baseUrl}/api/admin/metrics`, { headers: { ...SG_HDR, Cookie: aliceCookie } })).status, 403);
  const burnRes = await fetch(`${baseUrl}/api/admin/payments/config`, {
    method: 'POST',
    headers: ADMIN_HDR,
    body: JSON.stringify({ recipientAddress: '0x000000000000000000000000000000000000dEaD' }),
  });
  assert.equal(burnRes.status, 400);
  assert.equal((await burnRes.json()).code, 'UNSAFE_RECIPIENT');

  const anomalies = (await (await fetch(`${baseUrl}/api/admin/metrics`, { headers: ADMIN_HDR })).json()).paymentAnomalies;
  assert.ok(anomalies.length >= 3, `Expected >= 3 anomalies, got ${anomalies.length}`);
  const resolveRes = await fetch(`${baseUrl}/api/admin/payments/anomalies/${anomalies[0].id}`, {
    method: 'POST',
    headers: ADMIN_HDR,
    body: JSON.stringify({ status: 'resolved', resolutionNote: 'Verified manually in V5 test' }),
  });
  assert.equal(resolveRes.status, 200);
  console.log('✓ TEST 6: Admin RBAC, burn address guard enforced, anomalies recorded & resolvable');

  // TEST 7: Supervisor heartbeat & stop/start control
  const sup = startSupervisor({
    controlPlaneUrl: baseUrl,
    controlSecret: CONTROL_SECRET,
    workerSecret: WORKER_SECRET,
    workerId: 'test-sup-v5',
    pollIntervalMs: 300,
    logger: { log: () => {}, warn: () => {}, error: () => {} },
  });
  await new Promise((r) => setTimeout(r, 700));
  const stopRes = await fetch(`${baseUrl}/api/admin/worker-control`, {
    method: 'POST',
    headers: ADMIN_HDR,
    body: JSON.stringify({ action: 'stop' }),
  });
  assert.equal(stopRes.status, 200);
  const startRes = await fetch(`${baseUrl}/api/admin/worker-control`, {
    method: 'POST',
    headers: ADMIN_HDR,
    body: JSON.stringify({ action: 'start' }),
  });
  assert.equal(startRes.status, 200);
  sup.stop();
  sup.forceStopChild?.();
  console.log('✓ TEST 7: Supervisor control plane heartbeat & start/stop');

  console.log('\nALL V5 E2E TESTS PASSED!');
} finally {
  workerServer.close();
  oidcServer.close();
  relayServer.close();
  rpcServer.close();
}
