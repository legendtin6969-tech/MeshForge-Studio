import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * MeshForge Private Authenticated Storage & Moderation Relay (Singapore VPS).
 *
 * - Binds strictly to 127.0.0.1:8795 behind Nginx TLS (`/_meshforge_relay/`).
 * - Requires `Authorization: Bearer <RELAY_STORAGE_SECRET>` on every endpoint.
 * - Zero R2 fees; stores private job files isolated under STORAGE_ROOT with TTL cleanup.
 * - Forwards `/moderate` to local content safety moderator (`127.0.0.1:8796`); FAILS CLOSED.
 * - Never logs image bytes, base64, or original filenames.
 */

const HOST = process.env.RELAY_HOST || '127.0.0.1';
const PORT = Number(process.env.RELAY_PORT || 8795);
const STORAGE_ROOT = path.resolve(process.env.STORAGE_ROOT || '/var/lib/meshforge-relay');
const RELAY_SECRET = process.env.RELAY_STORAGE_SECRET || '';
const MODERATOR_URL = (process.env.MODERATOR_URL || 'http://127.0.0.1:8796').replace(/\/+$/, '');
const MODERATOR_SECRET = process.env.MODERATOR_SECRET || '';
const JOB_TTL_HOURS = Number(process.env.JOB_TTL_HOURS || 24);
const MAX_OBJECT_BYTES = Number(process.env.MAX_OBJECT_BYTES || 64 * 1024 * 1024);

if (!RELAY_SECRET) {
  console.error('[relay] FATAL: RELAY_STORAGE_SECRET must be set');
  process.exit(1);
}

fs.mkdirSync(STORAGE_ROOT, { recursive: true });

function safeEquals(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isAuthorized(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return false;
  return safeEquals(auth.slice(7).trim(), RELAY_SECRET);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function resolveSafeKeyPath(rawKey) {
  const decoded = decodeURIComponent(rawKey || '').replace(/^\/+/, '');
  if (!/^[a-zA-Z0-9._/-]{3,160}$/.test(decoded) || decoded.includes('..')) {
    return null;
  }
  const full = path.resolve(STORAGE_ROOT, decoded);
  if (!full.startsWith(STORAGE_ROOT + path.sep)) return null;
  return full;
}

async function readBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Payload too large');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Hourly TTL cleanup sweeper: removes expired private job artifacts and empty dirs
function sweepExpiredFiles() {
  const cutoff = Date.now() - JOB_TTL_HOURS * 60 * 60 * 1000;
  let removed = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(p);
        try {
          if (fs.readdirSync(p).length === 0) fs.rmdirSync(p);
        } catch {
          // ignore
        }
      } else {
        try {
          const st = fs.statSync(p);
          if (st.mtimeMs < cutoff) {
            fs.unlinkSync(p);
            removed += 1;
          }
        } catch {
          // ignore
        }
      }
    }
  };
  walk(STORAGE_ROOT);
  if (removed > 0) {
    console.log(`[relay] TTL sweeper removed ${removed} expired files (> ${JOB_TTL_HOURS}h)`);
  }
}

setInterval(sweepExpiredFiles, 60 * 60 * 1000).unref?.();
sweepExpiredFiles();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const pathname = url.pathname;
  const method = (req.method || 'GET').toUpperCase();

  try {
    if (!isAuthorized(req)) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    // Health check includes upstream local safety moderator status
    if (method === 'GET' && pathname === '/health') {
      let moderatorReady = false;
      let policyRegion = 'unknown';
      try {
        const mr = await fetch(`${MODERATOR_URL}/health`, { signal: AbortSignal.timeout(3000) });
        if (mr.ok) {
          const mj = await mr.json();
          moderatorReady = Boolean(mj.modelsLoaded);
          policyRegion = mj.policyRegion || 'unknown';
        }
      } catch {
        moderatorReady = false;
      }
      return sendJson(res, 200, {
        ok: true,
        moderatorReady,
        policyRegion,
        storageTtlHours: JOB_TTL_HOURS,
      });
    }

    // Fail-closed content safety moderation proxy (in-memory only, zero disk writes!)
    if (method === 'POST' && pathname === '/moderate') {
      const stage = req.headers['x-moderation-stage'] === 'output' ? 'output' : 'input';
      const policyRegion = String(req.headers['x-policy-region'] || '').slice(0, 32);
      const raw = await readBody(req, 12 * 1024 * 1024);
      try {
        const headers = {
          'Content-Type': 'application/octet-stream',
          'X-Moderation-Stage': stage,
        };
        if (policyRegion) headers['X-Policy-Region'] = policyRegion;
        if (MODERATOR_SECRET) headers.Authorization = `Bearer ${MODERATOR_SECRET}`;

        const mr = await fetch(`${MODERATOR_URL}/moderate`, {
          method: 'POST',
          headers,
          body: raw,
          signal: AbortSignal.timeout(25000),
        });
        const data = await mr.json().catch(() => ({
          decision: 'error',
          reasonCode: 'MODERATION_BAD_RESPONSE',
          message: 'Safety moderation returned an invalid response.',
        }));
        return sendJson(res, mr.status, data);
      } catch {
        return sendJson(res, 503, {
          decision: 'error',
          reasonCode: 'MODERATION_UNAVAILABLE',
          message: 'Content safety service is temporarily unavailable. Upload blocked safely; no quota was deducted.',
        });
      }
    }

    // Manual cleanup endpoint for immediate rejected/expired purge
    if (method === 'POST' && pathname === '/sweep') {
      sweepExpiredFiles();
      return sendJson(res, 200, { ok: true });
    }

    // Private object CRUD: /objects/<key>
    const objMatch = pathname.match(/^\/objects\/(.+)$/);
    if (objMatch) {
      const filePath = resolveSafeKeyPath(objMatch[1]);
      if (!filePath) return sendJson(res, 400, { error: 'Invalid object key' });

      if (method === 'PUT') {
        const buf = await readBody(req, MAX_OBJECT_BYTES);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, buf);
        return sendJson(res, 201, { ok: true, bytes: buf.length });
      }

      if (method === 'GET') {
        if (!fs.existsSync(filePath)) return sendJson(res, 404, { error: 'Not found' });
        const st = fs.statSync(filePath);
        res.writeHead(200, {
          'Content-Type': req.headers['x-content-type'] || 'application/octet-stream',
          'Content-Length': st.size,
          'Cache-Control': 'private, no-store, max-age=0',
          'X-Content-Type-Options': 'nosniff',
        });
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      if (method === 'DELETE') {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
        return sendJson(res, 200, { ok: true });
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    const status = Number(err.status || 500);
    return sendJson(res, status, { error: status >= 500 ? 'Internal relay error' : err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[relay] Listening on http://${HOST}:${PORT} root=${STORAGE_ROOT} ttl=${JOB_TTL_HOURS}h`);
});
