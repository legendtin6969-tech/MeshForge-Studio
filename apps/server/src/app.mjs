import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { getPublicPricingConfig } from '../../../packages/core/src/config.mjs';
import { parseGlbStats } from '../../../packages/core/src/glb-utils.mjs';
import {
  parseCookies,
  sha256Hex,
  signToken,
  SlidingWindowRateLimiter,
  timingSafeStringEqual,
  validateUploadedImage,
  verifyToken,
} from '../../../packages/core/src/security.mjs';
import { createPaymentProvider, validateTestnetChainId } from '../../../packages/core/src/payments.mjs';
import { createDatabase } from './db.mjs';
import { createPrivateStorage } from './storage.mjs';

const SESSION_COOKIE = 'mf_session';
const ADMIN_COOKIE = 'mf_admin';
const GATE_COOKIE = 'mf_preview_gate';

const GATE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>MeshForge Studio — Restricted Preview</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#07090e;color:#f2f5fa;font-family:Inter,-apple-system,sans-serif;padding:18px}
.card{width:100%;max-width:390px;padding:28px;border-radius:16px;background:#0e121b;border:1px solid rgba(255,255,255,.12);box-shadow:0 24px 60px rgba(0,0,0,.6)}
h1{margin:0 0 6px;font-size:20px}p{margin:0 0 18px;font-size:13px;color:#98a2b3;line-height:1.5}
input{width:100%;box-sizing:border-box;padding:11px 12px;border-radius:9px;border:1px solid rgba(255,255,255,.18);background:#07090e;color:#fff;font-size:14px;margin-bottom:12px}
button{width:100%;padding:11px;border-radius:9px;border:none;background:linear-gradient(135deg,#06b6d4,#0e7490);color:#fff;font-weight:600;cursor:pointer}
.err{color:#fda4af;font-size:12px;margin-top:10px;min-height:16px}</style></head>
<body><form class="card" id="f"><h1>Restricted Preview</h1><p>Enter the preview access passcode to continue. 受限预览环境，请输入访问口令。</p>
<input type="password" id="code" placeholder="Access passcode / 访问口令" autocomplete="off" required/><button type="submit">Unlock Preview</button><div class="err" id="err"></div></form>
<script>document.getElementById('f').onsubmit=async(e)=>{e.preventDefault();const err=document.getElementById('err');err.textContent='';
const r=await fetch('/api/gate/unlock',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:document.getElementById('code').value})});
if(r.ok)location.reload();else{const j=await r.json().catch(()=>({}));err.textContent=j.error||'Invalid passcode';}};</script></body></html>`;

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

function sendJson(res, status, data, extraHeaders = {}) {
  setSecurityHeaders(res);
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function appendCookie(res, cookieStr) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [cookieStr]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookieStr]);
  }
}

async function readBodyBuffer(req, limitBytes = 120 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) {
      const err = new Error('Payload too large');
      err.code = 'PAYLOAD_TOO_LARGE';
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req, limitBytes = 1024 * 1024) {
  const buf = await readBodyBuffer(req, limitBytes);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    const err = new Error('Invalid JSON body');
    err.code = 'INVALID_JSON';
    err.status = 400;
    throw err;
  }
}

async function parseMultipart(req, maxBytes) {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) {
    const err = new Error('Expected multipart/form-data request');
    err.code = 'INVALID_CONTENT_TYPE';
    err.status = 400;
    throw err;
  }
  const buf = await readBodyBuffer(req, maxBytes);
  const webReq = new Request('http://local/upload', {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: buf,
  });
  return webReq.formData();
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length > 0) {
    return xff.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

function serializeJob(job, db) {
  if (!job) return null;
  let meshStats = null;
  if (job.mesh_stats_json) {
    try {
      meshStats = JSON.parse(job.mesh_stats_json);
    } catch {
      meshStats = null;
    }
  }
  const queuePosition = job.status === 'queued' ? db.getQueuePosition(job) : 0;
  const elapsedSec =
    job.completed_at && job.created_at
      ? Number(((job.completed_at - job.created_at) / 1000).toFixed(1))
      : Number(((Date.now() - job.created_at) / 1000).toFixed(1));
  const processingSec =
    job.completed_at && job.claimed_at
      ? Number(((job.completed_at - job.claimed_at) / 1000).toFixed(1))
      : job.claimed_at
        ? Number(((Date.now() - job.claimed_at) / 1000).toFixed(1))
        : null;

  return {
    id: job.id,
    status: job.status,
    quotaSource: job.quota_source,
    entitlement: job.entitlement,
    queuePosition,
    errorCode: job.error_code || null,
    errorMessage: job.error_message || null,
    meshStats,
    previewUrl: job.status === 'succeeded' ? `/api/jobs/${job.id}/preview` : null,
    fullViewUrl:
      job.status === 'succeeded' && job.entitlement === 'unlocked' ? `/api/jobs/${job.id}/full-view` : null,
    previewSize: job.preview_size || null,
    fullSize: job.entitlement === 'unlocked' ? job.full_size || null : null,
    hasFullAsset: job.status === 'succeeded' && Boolean(job.full_size),
    createdAt: job.created_at,
    claimedAt: job.claimed_at || null,
    completedAt: job.completed_at || null,
    elapsedSec,
    processingSec,
  };
}

function serializeSession(session, db, config) {
  return {
    sessionId: session.id,
    recoveryCode: session.recovery_code,
    walletAddress: session.wallet_address || null,
    freeInitial: config.freeQuotaInitial,
    freeRemaining: session.free_remaining,
    freeReserved: session.free_reserved,
    paidCredits: session.paid_credits,
    paidReserved: session.paid_reserved,
    recentJobs: db.listSessionJobs(session.id, 15).map((j) => serializeJob(j, db)),
  };
}

export function createControlPlaneApp(config) {
  const db = createDatabase(config.dataDir, config);
  const storage = createPrivateStorage(config.storageDir);
  const paymentProvider = createPaymentProvider(config);
  const rateLimiter = new SlidingWindowRateLimiter();

  function makeCookie(name, value, maxAgeSec, httpOnly = true) {
    const isProd = process.env.NODE_ENV === 'production';
    const parts = [
      `${name}=${encodeURIComponent(value)}`,
      'Path=/',
      `Max-Age=${maxAgeSec}`,
      'SameSite=Lax',
    ];
    if (httpOnly) parts.push('HttpOnly');
    if (isProd) parts.push('Secure');
    return parts.join('; ');
  }

  function resolveSession(req, res, { createIfMissing = true } = {}) {
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies[SESSION_COOKIE];
    if (token) {
      const payload = verifyToken(token, config.sessionSecret);
      if (payload?.sid) {
        const existing = db.getSession(payload.sid);
        if (existing) return existing;
      }
    }
    if (!createIfMissing) return null;

    const ipHash = sha256Hex(getClientIp(req) + config.sessionSecret).slice(0, 24);
    const uaHash = sha256Hex((req.headers['user-agent'] || '') + config.sessionSecret).slice(0, 24);
    const created = db.createSession({ ipHash, uaHash });
    const signed = signToken(
      { sid: created.id, exp: Date.now() + 90 * 24 * 60 * 60 * 1000 },
      config.sessionSecret,
    );
    appendCookie(res, makeCookie(SESSION_COOKIE, signed, 90 * 24 * 60 * 60, true));
    return created;
  }

  function setSessionCookie(res, sessionId) {
    const signed = signToken(
      { sid: sessionId, exp: Date.now() + 90 * 24 * 60 * 60 * 1000 },
      config.sessionSecret,
    );
    appendCookie(res, makeCookie(SESSION_COOKIE, signed, 90 * 24 * 60 * 60, true));
  }

  function isWorkerAuthorized(req) {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) return false;
    const token = auth.slice(7).trim();
    return timingSafeStringEqual(token, config.workerSecret);
  }

  function isAdminAuthorized(req) {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      const token = auth.slice(7).trim();
      if (timingSafeStringEqual(token, config.adminToken)) return true;
    }
    const cookies = parseCookies(req.headers.cookie || '');
    const adminTok = cookies[ADMIN_COOKIE];
    if (adminTok) {
      const payload = verifyToken(adminTok, config.sessionSecret);
      if (payload?.role === 'admin') return true;
    }
    return false;
  }

  function isGateSatisfied(req) {
    if (!config.previewAccessCode) return true;
    if (isAdminAuthorized(req)) return true;
    const cookies = parseCookies(req.headers.cookie || '');
    const gateTok = cookies[GATE_COOKIE];
    if (gateTok) {
      const payload = verifyToken(gateTok, config.sessionSecret);
      if (payload?.gate === true) return true;
    }
    return false;
  }

  async function runPreQueueModeration(rawBuf, stage = 'input') {
    if (!config.moderationUrl) {
      if (config.moderationRequired) {
        return {
          ok: false,
          status: 503,
          decision: 'error',
          category: 'service',
          reasonCode: 'MODERATION_UNAVAILABLE',
          error: 'Content safety moderation is not configured. Upload blocked safely; no quota was deducted.',
        };
      }
      return { ok: true, decision: 'allow', reasonCode: 'MODERATION_DISABLED_DEV', category: null };
    }
    try {
      const headers = {
        'Content-Type': 'application/octet-stream',
        'X-Moderation-Stage': stage,
        'X-Policy-Region': config.policyRegion,
      };
      if (config.moderationSecret) headers.Authorization = `Bearer ${config.moderationSecret}`;
      const mr = await fetch(`${config.moderationUrl.replace(/\/+$/, '')}/moderate`, {
        method: 'POST',
        headers,
        body: rawBuf,
        signal: AbortSignal.timeout(25000),
      });
      const data = await mr.json().catch(() => null);
      if (!data) {
        return {
          ok: false,
          status: 503,
          decision: 'error',
          category: 'service',
          reasonCode: 'MODERATION_UNAVAILABLE',
          error: 'Content safety service returned an invalid response. Upload blocked safely; no quota was deducted.',
        };
      }
      if (data.decision === 'allow' && mr.ok) {
        return { ok: true, decision: 'allow', category: null, reasonCode: 'ALLOWED', policyRegion: data.policyRegion };
      }
      if (data.decision === 'reject') {
        return {
          ok: false,
          status: 422,
          decision: 'reject',
          category: data.category || 'policy',
          reasonCode: data.reasonCode || 'CONTENT_POLICY_REJECTED',
          error: data.message || 'Image rejected by content safety policy. No quota was deducted.',
          policyRegion: data.policyRegion,
        };
      }
      return {
        ok: false,
        status: 503,
        decision: 'error',
        category: 'service',
        reasonCode: data.reasonCode || 'MODERATION_UNAVAILABLE',
        error: data.message || 'Content safety service is temporarily unavailable. No quota was deducted.',
      };
    } catch {
      return {
        ok: false,
        status: 503,
        decision: 'error',
        category: 'service',
        reasonCode: 'MODERATION_UNAVAILABLE',
        error: 'Content safety service is temporarily unavailable. Upload blocked safely; no quota was deducted.',
      };
    }
  }

  function serveStatic(req, res, pathname) {
    if (!fs.existsSync(config.webDistDir)) {
      sendJson(res, 200, {
        service: 'MeshForge Studio Control Plane',
        status: 'running',
        note: 'Frontend dist not built yet. Run pnpm build.',
      });
      return;
    }
    const cleanPath = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
    let filePath = path.join(config.webDistDir, cleanPath === '/' ? 'index.html' : cleanPath);
    if (!filePath.startsWith(config.webDistDir)) {
      sendJson(res, 403, { error: 'Forbidden' });
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback for frontend routes like /admin
      filePath = path.join(config.webDistDir, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = STATIC_MIME[ext] || 'application/octet-stream';
    const stat = fs.statSync(filePath);
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(filePath).pipe(res);
  }

  function streamPrivateFile(res, filePath, { contentType, filename = null }) {
    const stat = fs.statSync(filePath);
    setSecurityHeaders(res);
    const headers = {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': 'private, no-store, max-age=0',
    };
    if (filename) {
      headers['Content-Disposition'] = `attachment; filename="${filename}"`;
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  }

  // Periodic timeout & TTL cleanup sweeper
  const sweepInterval = setInterval(() => {
    try {
      db.sweepTimeouts();
      rateLimiter.prune();
      const expired = db.getExpiredJobIds();
      for (const jobId of expired) {
        storage.deleteJobDir(jobId);
      }
    } catch {
      // Keep server alive
    }
  }, 5 * 60 * 1000);
  sweepInterval.unref?.();

  async function handleRequest(req, res) {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    try {
      // --- PREVIEW ACCESS PASSCODE GATE ---
      if (method === 'GET' && pathname === '/api/gate/status') {
        return sendJson(res, 200, {
          required: Boolean(config.previewAccessCode),
          unlocked: isGateSatisfied(req),
        });
      }

      if (method === 'POST' && pathname === '/api/gate/unlock') {
        if (!config.previewAccessCode) {
          return sendJson(res, 200, { unlocked: true });
        }
        const ip = getClientIp(req);
        const rl = rateLimiter.check(`gate:${ip}`, 15, 15 * 60 * 1000);
        if (!rl.allowed) {
          return sendJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many passcode attempts. Try again later.' });
        }
        const body = await readJsonBody(req);
        if (!timingSafeStringEqual(String(body.code || '').trim(), config.previewAccessCode)) {
          return sendJson(res, 401, { code: 'INVALID_PASSCODE', error: 'Invalid preview access passcode.' });
        }
        const tok = signToken({ gate: true, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 }, config.sessionSecret);
        appendCookie(res, makeCookie(GATE_COOKIE, tok, 7 * 24 * 60 * 60, true));
        return sendJson(res, 200, { unlocked: true });
      }

      // Bypass gate ONLY for worker Bearer API and admin endpoints
      const isWorkerOrAdminRoute = pathname.startsWith('/api/worker/') || pathname.startsWith('/api/admin/');
      if (!isWorkerOrAdminRoute && !isGateSatisfied(req)) {
        if (pathname.startsWith('/api/')) {
          return sendJson(res, 401, {
            code: 'PREVIEW_GATE_REQUIRED',
            error: 'Preview access passcode required.',
          });
        }
        if (method === 'GET' && !pathname.startsWith('/admin')) {
          setSecurityHeaders(res);
          res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(GATE_HTML);
          return;
        }
      }

      // --- PUBLIC HEALTH & CONFIG ---
      if (method === 'GET' && pathname === '/api/health') {
        db.sweepTimeouts();
        const workers = db.getWorkersStatus();
        const onlineWorkers = workers.filter((w) => w.online);
        return sendJson(res, 200, {
          ok: true,
          service: 'meshforge-studio',
          timestamp: Date.now(),
          workerOnline: onlineWorkers.length > 0,
          onlineWorkerCount: onlineWorkers.length,
          intakeEnabled: db.isIntakeEnabled(),
          policyRegion: config.policyRegion,
          moderationConfigured: Boolean(config.moderationUrl),
          queueDepth: db.getQueueDepth(),
          config: getPublicPricingConfig(config),
        });
      }

      // --- COPYRIGHT & ABUSE COMPLAINT REPORT ---
      if (method === 'POST' && pathname === '/api/reports') {
        const ip = getClientIp(req);
        const rl = rateLimiter.check(`report:${ip}`, 10, 60 * 60 * 1000);
        if (!rl.allowed) {
          return sendJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many reports submitted. Please wait.' });
        }
        const session = resolveSession(req, res, { createIfMissing: false });
        const body = await readJsonBody(req);
        const description = String(body.description || '').trim();
        if (description.length < 10) {
          return sendJson(res, 400, { code: 'INVALID_REPORT', error: 'Please provide at least 10 characters of detail.' });
        }
        const report = db.createAbuseReport({
          sessionId: session?.id || null,
          jobId: body.jobId ? String(body.jobId).slice(0, 40) : null,
          reportType: body.reportType || 'copyright',
          description,
          contact: body.contact || null,
        });
        return sendJson(res, 201, { ok: true, reportId: report.id, status: report.status });
      }

      // --- GUEST SESSION ---
      if (method === 'GET' && pathname === '/api/session') {
        const session = resolveSession(req, res, { createIfMissing: true });
        return sendJson(res, 200, serializeSession(session, db, config));
      }

      if (method === 'POST' && pathname === '/api/session/recover') {
        const ip = getClientIp(req);
        const rl = rateLimiter.check(`recover:${ip}`, 15, 60 * 60 * 1000);
        if (!rl.allowed) {
          return sendJson(res, 429, { error: 'Too many recovery attempts. Try again later.', code: 'RATE_LIMITED' });
        }
        const body = await readJsonBody(req);
        let found = null;
        if (body.recoveryCode) {
          found = db.getSessionByRecoveryCode(String(body.recoveryCode));
        } else if (body.walletAddress) {
          if (!/^0x[0-9a-fA-F]{40}$/.test(String(body.walletAddress))) {
            return sendJson(res, 400, { error: 'Invalid wallet address format.', code: 'INVALID_WALLET' });
          }
          found = db.getSessionByWallet(String(body.walletAddress));
        }
        if (!found) {
          return sendJson(res, 404, {
            error: 'No matching guest session or paid order found for that recovery code or wallet.',
            code: 'SESSION_NOT_FOUND',
          });
        }
        setSessionCookie(res, found.id);
        return sendJson(res, 200, { recovered: true, ...serializeSession(found, db, config) });
      }

      // --- CREATE GENERATION JOB ---
      if (method === 'POST' && pathname === '/api/jobs') {
        const session = resolveSession(req, res, { createIfMissing: true });
        if (!db.isIntakeEnabled()) {
          return sendJson(res, 503, {
            code: 'INTAKE_CLOSED',
            error: 'Testing window is currently closed. Please try again when the operator opens a session. No quota was deducted.',
          });
        }
        const ipKey = `jobs:ip:${sha256Hex(getClientIp(req)).slice(0, 16)}`;
        const ipRl = rateLimiter.check(ipKey, config.rateLimitJobsPerHour, 60 * 60 * 1000);
        if (!ipRl.allowed) {
          return sendJson(res, 429, {
            code: 'RATE_LIMITED',
            error: `Rate limit exceeded. Retry in ${ipRl.retryAfterSec}s.`,
          });
        }

        const form = await parseMultipart(req, config.maxUploadBytes + 2 * 1024 * 1024);
        const file = form.get('image');
        if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
          return sendJson(res, 400, { code: 'MISSING_IMAGE', error: 'Please upload a valid PNG, JPEG, or WebP image.' });
        }

        const rawBuf = Buffer.from(await file.arrayBuffer());
        const validation = validateUploadedImage(
          rawBuf,
          config.maxUploadBytes,
          config.maxImageDim,
          config.maxImagePixels,
        );
        if (!validation.ok) {
          db.logModerationEvent({
            sessionId: session.id,
            stage: 'input',
            decision: 'reject',
            category: 'invalid_file',
            reasonCode: validation.code,
            policyRegion: config.policyRegion,
          });
          return sendJson(res, 400, { code: validation.code, error: validation.error, canRetry: true });
        }

        // Synchronous PRE-QUEUE content safety moderation (runs BEFORE queue & BEFORE quota deduction!)
        const mod = await runPreQueueModeration(rawBuf, 'input');
        db.logModerationEvent({
          sessionId: session.id,
          stage: 'input',
          decision: mod.decision,
          category: mod.category,
          reasonCode: mod.reasonCode,
          policyRegion: mod.policyRegion || config.policyRegion,
        });
        if (!mod.ok) {
          return sendJson(res, mod.status, {
            code: mod.reasonCode,
            category: mod.category,
            error: mod.error,
            canRetry: true,
          });
        }

        // If user is out of free & paid credits, apply stricter rate limit on preview-only jobs
        const freshSession = db.getSession(session.id);
        if (freshSession.free_remaining <= 0 && freshSession.paid_credits <= 0) {
          const prevRl = rateLimiter.check(
            `preview:${session.id}`,
            config.rateLimitPreviewOnlyPerHour,
            60 * 60 * 1000,
          );
          if (!prevRl.allowed) {
            return sendJson(res, 429, {
              code: 'PREVIEW_RATE_LIMITED',
              error: `Preview-only limit reached. Please wait ${prevRl.retryAfterSec}s or purchase credits.`,
            });
          }
        }

        const idempotencyKey =
          (req.headers['idempotency-key'] && String(req.headers['idempotency-key']).slice(0, 128)) ||
          (form.get('idempotencyKey') && String(form.get('idempotencyKey')).slice(0, 128)) ||
          null;
        const removeBgRaw = form.get('removeBg');
        const removeBg = removeBgRaw === null ? true : String(removeBgRaw) !== 'false' && String(removeBgRaw) !== '0';

        const { deduplicated, job } = db.createJobAtomic({
          sessionId: session.id,
          idempotencyKey,
          inputSha256: validation.sha256,
          inputExt: validation.ext,
          inputSize: validation.size,
          removeBg,
        });

        if (!deduplicated) {
          storage.writeInput(job.id, validation.ext, rawBuf);
        }

        const updatedSession = db.getSession(session.id);
        const workers = db.getWorkersStatus();
        const workerOnline = workers.some((w) => w.online);

        return sendJson(res, deduplicated ? 200 : 201, {
          deduplicated,
          workerOnline,
          job: serializeJob(job, db),
          session: {
            freeRemaining: updatedSession.free_remaining,
            freeReserved: updatedSession.free_reserved,
            paidCredits: updatedSession.paid_credits,
            paidReserved: updatedSession.paid_reserved,
          },
        });
      }

      // --- JOB STATUS ---
      const jobMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)$/);
      if (method === 'GET' && jobMatch) {
        const session = resolveSession(req, res, { createIfMissing: false });
        if (!session) return sendJson(res, 401, { code: 'UNAUTHORIZED', error: 'Guest session required.' });
        db.sweepTimeouts();
        const job = db.getJob(jobMatch[1]);
        if (!job) return sendJson(res, 404, { code: 'NOT_FOUND', error: 'Job not found.' });
        if (job.session_id !== session.id) {
          return sendJson(res, 403, { code: 'FORBIDDEN', error: 'You do not have access to this job.' });
        }
        const workers = db.getWorkersStatus();
        return sendJson(res, 200, {
          workerOnline: workers.some((w) => w.online),
          job: serializeJob(job, db),
        });
      }

      // --- CANCEL JOB ---
      const cancelMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        const session = resolveSession(req, res, { createIfMissing: false });
        if (!session) return sendJson(res, 401, { code: 'UNAUTHORIZED', error: 'Guest session required.' });
        const result = db.cancelJobAtomic(cancelMatch[1], session.id);
        if (result.error === 'NOT_FOUND') return sendJson(res, 404, { code: 'NOT_FOUND', error: 'Job not found.' });
        if (result.error === 'FORBIDDEN') return sendJson(res, 403, { code: 'FORBIDDEN', error: 'Forbidden.' });
        if (result.error === 'CANNOT_CANCEL') {
          return sendJson(res, 409, {
            code: 'CANNOT_CANCEL',
            error: 'Job has already finished and cannot be cancelled.',
            job: serializeJob(result.job, db),
          });
        }
        const updatedSession = db.getSession(session.id);
        return sendJson(res, 200, {
          cancelled: true,
          refunded: Boolean(result.refunded),
          job: serializeJob(result.job, db),
          session: {
            freeRemaining: updatedSession.free_remaining,
            freeReserved: updatedSession.free_reserved,
            paidCredits: updatedSession.paid_credits,
            paidReserved: updatedSession.paid_reserved,
          },
        });
      }

      // --- PREVIEW GLB (CLAY ONLY — NEVER FULL PAID FILE) ---
      const previewMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)\/preview$/);
      if (method === 'GET' && previewMatch) {
        const session = resolveSession(req, res, { createIfMissing: false });
        if (!session) return sendJson(res, 401, { code: 'UNAUTHORIZED', error: 'Guest session required.' });
        const job = db.getJob(previewMatch[1]);
        if (!job) return sendJson(res, 404, { code: 'NOT_FOUND', error: 'Job not found.' });
        if (job.session_id !== session.id) {
          return sendJson(res, 403, { code: 'FORBIDDEN', error: 'You do not have access to this preview.' });
        }
        if (job.status !== 'succeeded') {
          return sendJson(res, 409, { code: 'JOB_NOT_READY', error: 'Preview is not ready yet.' });
        }
        const previewPath = storage.getPreviewPath(job.id);
        if (!previewPath) {
          return sendJson(res, 404, { code: 'PREVIEW_EXPIRED', error: 'Preview asset has expired or been cleaned up.' });
        }
        return streamPrivateFile(res, previewPath, { contentType: 'model/gltf-binary' });
      }

      // --- FULL PBR VIEWER STREAM (ONLY WHEN UNLOCKED!) ---
      const fullViewMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)\/full-view$/);
      if (method === 'GET' && fullViewMatch) {
        const session = resolveSession(req, res, { createIfMissing: false });
        if (!session) return sendJson(res, 401, { code: 'UNAUTHORIZED', error: 'Guest session required.' });
        const job = db.getJob(fullViewMatch[1]);
        if (!job) return sendJson(res, 404, { code: 'NOT_FOUND', error: 'Job not found.' });
        if (job.session_id !== session.id) {
          return sendJson(res, 403, { code: 'FORBIDDEN', error: 'You do not have access to this asset.' });
        }
        if (job.status !== 'succeeded') {
          return sendJson(res, 409, { code: 'JOB_NOT_READY', error: 'Asset is not ready yet.' });
        }
        if (job.entitlement !== 'unlocked') {
          return sendJson(res, 402, {
            code: 'PAYMENT_REQUIRED',
            error: 'Free credits exhausted. Unlock this asset to inspect and download the full PBR GLB.',
            skus: config.skus,
          });
        }
        const fullPath = storage.getFullPath(job.id);
        if (!fullPath) {
          return sendJson(res, 404, { code: 'ASSET_EXPIRED', error: 'Full asset has expired or been cleaned up.' });
        }
        return streamPrivateFile(res, fullPath, { contentType: 'model/gltf-binary' });
      }

      // --- ISSUE SHORT-LIVED DOWNLOAD TOKEN ---
      const dlTokenMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)\/download-token$/);
      if (method === 'POST' && dlTokenMatch) {
        const session = resolveSession(req, res, { createIfMissing: false });
        if (!session) return sendJson(res, 401, { code: 'UNAUTHORIZED', error: 'Guest session required.' });
        const job = db.getJob(dlTokenMatch[1]);
        if (!job) return sendJson(res, 404, { code: 'NOT_FOUND', error: 'Job not found.' });
        if (job.session_id !== session.id) {
          return sendJson(res, 403, { code: 'FORBIDDEN', error: 'You do not own this asset.' });
        }
        if (job.status !== 'succeeded') {
          return sendJson(res, 409, { code: 'JOB_NOT_READY', error: 'Asset is not finished yet.' });
        }
        if (job.entitlement !== 'unlocked') {
          return sendJson(res, 402, {
            code: 'PAYMENT_REQUIRED',
            error: 'Full PBR GLB download requires unlocking this asset or purchasing credits.',
            skus: config.skus,
          });
        }
        const fullPath = storage.getFullPath(job.id);
        if (!fullPath) {
          return sendJson(res, 404, { code: 'ASSET_EXPIRED', error: 'Full asset has expired or been cleaned up.' });
        }
        const exp = Date.now() + config.downloadTokenTtlSeconds * 1000;
        const token = signToken(
          { jobId: job.id, sessionId: session.id, asset: 'full', exp },
          config.downloadTokenSecret,
        );
        return sendJson(res, 200, {
          token,
          url: `/api/downloads/${encodeURIComponent(token)}`,
          expiresAt: exp,
          ttlSeconds: config.downloadTokenTtlSeconds,
        });
      }

      // --- DOWNLOAD WITH SHORT-LIVED SIGNED TOKEN ---
      const downloadMatch = pathname.match(/^\/api\/downloads\/(.+)$/);
      if (method === 'GET' && downloadMatch) {
        const rawToken = decodeURIComponent(downloadMatch[1]);
        const payload = verifyToken(rawToken, config.downloadTokenSecret);
        if (!payload || payload.asset !== 'full' || !payload.jobId || !payload.sessionId) {
          return sendJson(res, 401, {
            code: 'INVALID_OR_EXPIRED_TOKEN',
            error: 'Download link is invalid or has expired. Please request a fresh link.',
          });
        }
        // Strictly verify current caller holds the matching session cookie (stops link forwarding!)
        const session = resolveSession(req, res, { createIfMissing: false });
        if (!session || session.id !== payload.sessionId) {
          return sendJson(res, 403, {
            code: 'SESSION_MISMATCH',
            error: 'This download link is bound to a different session.',
          });
        }
        const job = db.getJob(payload.jobId);
        if (!job || job.entitlement !== 'unlocked') {
          return sendJson(res, 402, { code: 'PAYMENT_REQUIRED', error: 'Asset is locked.' });
        }
        const fullPath = storage.getFullPath(job.id);
        if (!fullPath) {
          return sendJson(res, 404, { code: 'ASSET_EXPIRED', error: 'File no longer exists.' });
        }
        return streamPrivateFile(res, fullPath, {
          contentType: 'model/gltf-binary',
          filename: `meshforge-${job.id.slice(4, 12)}-pbr.glb`,
        });
      }

      // --- PAYMENTS (TESTNET-ONLY PLUGGABLE MODULE) ---
      if (method === 'POST' && pathname === '/api/payments/intents') {
        const session = resolveSession(req, res, { createIfMissing: true });
        const body = await readJsonBody(req);
        const sku = String(body.sku || 'single_unlock');
        const chainId = body.chainId || '0xaa36a7';
        const jobId = body.jobId ? String(body.jobId) : null;

        if (sku === 'single_unlock') {
          if (!jobId) {
            return sendJson(res, 400, { code: 'MISSING_JOB_ID', error: 'jobId is required for single_unlock.' });
          }
          const job = db.getJob(jobId);
          if (!job) return sendJson(res, 404, { code: 'NOT_FOUND', error: 'Job not found.' });
          if (job.session_id !== session.id) {
            return sendJson(res, 403, { code: 'FORBIDDEN', error: 'You do not own this job.' });
          }
        }

        const params = paymentProvider.createIntentParams({ sku, chainId });
        const intent = db.createPaymentIntent({ sessionId: session.id, jobId, params });
        return sendJson(res, 201, {
          intent: {
            id: intent.id,
            sku: intent.sku,
            jobId: intent.job_id,
            amountUsd: intent.amount_usd,
            amountTestEth: intent.amount_test_eth,
            amountWeiHex: intent.amount_wei_hex,
            chainId: intent.chain_id,
            chainName: params.chainName,
            toAddress: intent.to_address,
            status: intent.status,
            provider: intent.provider,
            testnetOnly: true,
            expiresAt: intent.expires_at,
          },
        });
      }

      if (method === 'POST' && pathname === '/api/payments/verify') {
        const session = resolveSession(req, res, { createIfMissing: false });
        if (!session) return sendJson(res, 401, { code: 'UNAUTHORIZED', error: 'Guest session required.' });
        const body = await readJsonBody(req);
        const intentId = String(body.intentId || '');
        const intent = db.getPaymentIntent(intentId);
        if (!intent) return sendJson(res, 404, { code: 'INTENT_NOT_FOUND', error: 'Payment intent not found.' });
        if (intent.session_id !== session.id) {
          return sendJson(res, 403, { code: 'FORBIDDEN', error: 'Intent belongs to another session.' });
        }

        // Allow client to report wallet rejection / simulated failure explicitly
        if (body.failed === true) {
          const updated = db.markPaymentFailed({
            intentId,
            errorCode: String(body.errorCode || 'USER_REJECTED').slice(0, 64),
          });
          return sendJson(res, 400, {
            verified: false,
            code: updated.error_code,
            error: 'Testnet transaction was rejected or failed. Asset remains locked.',
            intentStatus: updated.status,
          });
        }

        const chainCheck = validateTestnetChainId(body.chainId || intent.chain_id);
        if (!chainCheck.ok) {
          return sendJson(res, 400, { verified: false, code: chainCheck.code, error: chainCheck.error });
        }

        const verifyRes = await paymentProvider.verifyTransaction({
          intent,
          txHash: body.txHash,
          walletAddress: body.walletAddress,
          chainId: body.chainId || intent.chain_id,
          simulated: Boolean(body.simulated),
        });

        if (!verifyRes.ok) {
          if (verifyRes.code === 'TX_REVERTED' || verifyRes.code === 'TX_WRONG_RECIPIENT') {
            db.markPaymentFailed({ intentId, errorCode: verifyRes.code });
          }
          return sendJson(res, 400, {
            verified: false,
            code: verifyRes.code,
            error: verifyRes.error,
          });
        }

        const confirm = db.confirmPaymentAtomic({
          intentId,
          sessionId: session.id,
          txHash: verifyRes.txHash,
          walletAddress: body.walletAddress || null,
        });
        if (!confirm.ok) {
          return sendJson(res, confirm.status || 400, {
            verified: false,
            code: confirm.code,
            error:
              confirm.code === 'TX_HASH_ALREADY_USED'
                ? 'This transaction hash has already been redeemed.'
                : 'Failed to confirm payment intent.',
          });
        }

        return sendJson(res, 200, {
          verified: true,
          mode: verifyRes.mode,
          intentId: confirm.intent.id,
          unlockedJobId: confirm.unlockedJobId || null,
          creditsAdded: confirm.creditsAdded || 0,
          session: serializeSession(confirm.session || db.getSession(session.id), db, config),
        });
      }

      // --- WORKER OUTBOUND API (AUTHENTICATED WITH WORKER_SECRET) ---
      if (pathname.startsWith('/api/worker/')) {
        if (!isWorkerAuthorized(req)) {
          return sendJson(res, 401, { code: 'WORKER_UNAUTHORIZED', error: 'Invalid worker bearer token.' });
        }

        if (method === 'POST' && pathname === '/api/worker/claim') {
          const body = await readJsonBody(req);
          const workerId = String(body.workerId || 'worker-unknown').slice(0, 64);
          const modelAdapter = String(body.modelAdapter || 'unknown').slice(0, 64);
          const job = db.claimNextJob({ workerId, modelAdapter });
          if (!job) {
            return sendJson(res, 200, { job: null });
          }
          return sendJson(res, 200, {
            job: {
              id: job.id,
              inputExt: job.input_ext,
              inputSize: job.input_size,
              removeBg: Boolean(job.remove_bg),
              createdAt: job.created_at,
            },
          });
        }

        const wInputMatch = pathname.match(/^\/api\/worker\/jobs\/(job_[a-zA-Z0-9_-]+)\/input$/);
        if (method === 'GET' && wInputMatch) {
          const job = db.getJob(wInputMatch[1]);
          if (!job) return sendJson(res, 404, { code: 'NOT_FOUND', error: 'Job not found.' });
          const buf = storage.readInput(job.id, job.input_ext);
          if (!buf) return sendJson(res, 404, { code: 'INPUT_MISSING', error: 'Input file missing.' });
          const mime =
            job.input_ext === 'png' ? 'image/png' : job.input_ext === 'webp' ? 'image/webp' : 'image/jpeg';
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': buf.length,
            'Cache-Control': 'no-store',
          });
          res.end(buf);
          return;
        }

        const wHbMatch = pathname.match(/^\/api\/worker\/jobs\/(job_[a-zA-Z0-9_-]+)\/heartbeat$/);
        if (method === 'POST' && wHbMatch) {
          const body = await readJsonBody(req);
          const hb = db.heartbeatJob({
            jobId: wHbMatch[1],
            workerId: String(body.workerId || 'worker-unknown').slice(0, 64),
            modelAdapter: body.modelAdapter ? String(body.modelAdapter).slice(0, 64) : undefined,
          });
          return sendJson(res, 200, hb);
        }

        const wCompleteMatch = pathname.match(/^\/api\/worker\/jobs\/(job_[a-zA-Z0-9_-]+)\/complete$/);
        if (method === 'POST' && wCompleteMatch) {
          const jobId = wCompleteMatch[1];
          const form = await parseMultipart(req, 150 * 1024 * 1024);
          const previewFile = form.get('previewGlb');
          const fullFile = form.get('fullGlb');
          if (!previewFile || !fullFile || typeof previewFile === 'string' || typeof fullFile === 'string') {
            return sendJson(res, 400, { code: 'MISSING_OUTPUTS', error: 'Both previewGlb and fullGlb are required.' });
          }

          const previewBuffer = Buffer.from(await previewFile.arrayBuffer());
          const fullBuffer = Buffer.from(await fullFile.arrayBuffer());

          // Validate both are genuine GLB v2 binaries
          let previewStats;
          let fullStats;
          try {
            previewStats = parseGlbStats(previewBuffer);
            fullStats = parseGlbStats(fullBuffer);
          } catch (e) {
            return sendJson(res, 400, { code: 'INVALID_GLB', error: `Invalid GLB output: ${e.message}` });
          }

          const workerId = form.get('workerId') ? String(form.get('workerId')).slice(0, 64) : null;
          const modelAdapter = form.get('modelAdapter') ? String(form.get('modelAdapter')).slice(0, 64) : null;

          // Ensure preview never equals full paid PBR bytes
          if (previewStats.hasPbrTextures) {
            return sendJson(res, 400, {
              code: 'PREVIEW_CONTAINS_PBR',
              error: 'Safety guard: previewGlb must not contain PBR textures.',
            });
          }

          storage.writeOutputs(jobId, { previewBuffer, fullBuffer });
          const meshStats = {
            vertices: fullStats.vertices,
            triangles: fullStats.triangles,
            meshes: fullStats.meshes,
            materials: fullStats.materials,
            textures: fullStats.textures,
            hasPbrTextures: fullStats.hasPbrTextures,
            pbrMaps: fullStats.pbrMaps,
            fullBytes: fullBuffer.length,
            previewBytes: previewBuffer.length,
          };

          const result = db.completeJobAtomic({
            jobId,
            workerId,
            modelAdapter,
            meshStats,
            previewSize: previewBuffer.length,
            fullSize: fullBuffer.length,
          });
          if (!result.ok) {
            return sendJson(res, result.status || 400, { code: result.code, error: 'Could not complete job.' });
          }
          return sendJson(res, 200, { ok: true, jobId, meshStats });
        }

        const wFailMatch = pathname.match(/^\/api\/worker\/jobs\/(job_[a-zA-Z0-9_-]+)\/fail$/);
        if (method === 'POST' && wFailMatch) {
          const body = await readJsonBody(req);
          const result = db.failJobAtomic({
            jobId: wFailMatch[1],
            workerId: body.workerId ? String(body.workerId).slice(0, 64) : null,
            errorCode: body.errorCode ? String(body.errorCode).slice(0, 64) : 'GENERATION_FAILED',
            errorMessage: body.errorMessage ? String(body.errorMessage).slice(0, 300) : 'Generation failed.',
          });
          if (!result.ok) {
            return sendJson(res, result.status || 400, { code: result.code });
          }
          return sendJson(res, 200, { ok: true, refunded: Boolean(result.refunded) });
        }

        return sendJson(res, 404, { code: 'NOT_FOUND', error: 'Worker endpoint not found.' });
      }

      // --- ADMIN API (PRIVACY-PRESERVING METRICS ONLY — NO USER IMAGES) ---
      if (method === 'POST' && pathname === '/api/admin/login') {
        const ip = getClientIp(req);
        const rl = rateLimiter.check(`admin:${ip}`, 15, 15 * 60 * 1000);
        if (!rl.allowed) {
          return sendJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many login attempts.' });
        }
        const body = await readJsonBody(req);
        if (!timingSafeStringEqual(String(body.token || ''), config.adminToken)) {
          return sendJson(res, 401, { code: 'INVALID_ADMIN_TOKEN', error: 'Invalid admin token.' });
        }
        const tok = signToken({ role: 'admin', exp: Date.now() + 12 * 60 * 60 * 1000 }, config.sessionSecret);
        appendCookie(res, makeCookie(ADMIN_COOKIE, tok, 12 * 60 * 60, true));
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && pathname === '/api/admin/logout') {
        appendCookie(res, makeCookie(ADMIN_COOKIE, '', 0, true));
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'GET' && pathname === '/api/admin/metrics') {
        if (!isAdminAuthorized(req)) {
          return sendJson(res, 401, { code: 'ADMIN_UNAUTHORIZED', error: 'Admin authentication required.' });
        }
        db.sweepTimeouts();
        return sendJson(res, 200, db.getAdminMetrics());
      }

      if (method === 'POST' && pathname === '/api/admin/settings') {
        if (!isAdminAuthorized(req)) {
          return sendJson(res, 401, { code: 'ADMIN_UNAUTHORIZED', error: 'Admin authentication required.' });
        }
        const body = await readJsonBody(req);
        if (typeof body.intakeEnabled === 'boolean') {
          db.setIntakeEnabled(body.intakeEnabled);
        }
        return sendJson(res, 200, { ok: true, intakeEnabled: db.isIntakeEnabled() });
      }

      // Unknown API route
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { code: 'NOT_FOUND', error: 'API endpoint not found.' });
      }

      // Static frontend serving
      return serveStatic(req, res, pathname);
    } catch (err) {
      const status = Number(err.status || 500);
      const code = err.code || 'INTERNAL_ERROR';
      if (status >= 500) {
        console.error('[server error]', method, pathname, err.message);
      }
      return sendJson(res, status, {
        code,
        error: status >= 500 ? 'Internal server error.' : err.message,
      });
    }
  }

  const server = http.createServer(handleRequest);

  return {
    server,
    db,
    storage,
    listen(port = config.port, host = config.host) {
      return new Promise((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ port: addr.port, host: addr.address, url: `http://${addr.address}:${addr.port}` });
        });
      });
    },
    close() {
      clearInterval(sweepInterval);
      return new Promise((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
      });
    },
  };
}
