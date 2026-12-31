/**
 * MeshForge Studio V4 — Independent Cloudflare Worker Control Plane
 *
 * - Runs alongside any pre-existing Workers (never replaces them).
 * - Free Google OAuth 2.0 + OIDC PKCE Sign-In (auto-registers on first login, 3 free credits default).
 * - Zero email verification services, zero paid add-ons; mainnet payments stay inert until an owner wallet is configured.
 * - Private artifact storage & fail-closed content moderation on a VPS relay (NO R2).
 * - GPU inference runs strictly on outbound-polling workstation worker behind least-privilege supervisor.
 * - Strict RBAC separating regular users and administrators on /admin and /api/admin/*.
 */

import { resolveTerritory } from './territory.ts';
import {
  computeCapacityState,
  commitJobQuota,
  createPricingVersion,
  formatMicro,
  getCurrentPricing,
  getNextUtcMonthResetMs,
  getPricingHistory,
  getUtcMonthKey,
  refundJobQuota,
  reserveJobQuota,
  syncUserEntitlements,
  validatePricingConfig,
  type PlanCode,
  type PricingConfig,
  type QualityTierId,
  type TokenSymbol,
} from './pricing.ts';
import {
  encodeErc20Transfer,
  getPaymentNetworksConfig,
  isSafeRecipientAddress,
  isValidEthAddress,
  isValidTxHash,
  logPaymentAnomaly,
  microToTokenUnits,
  normalizeChainId,
  verifyErc20PaymentOnChain,
} from './payments.ts';

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  RELAY_STORAGE_URL: string;
  RELAY_STORAGE_SECRET: string;
  SESSION_SECRET: string;
  DOWNLOAD_TOKEN_SECRET: string;
  WORKER_SECRET: string;
  WORKER_CONTROL_SECRET?: string;
  ADMIN_TOKEN: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  GOOGLE_TOKEN_ENDPOINT?: string;
  GOOGLE_JWKS_URI?: string;
  EDGE_PROXY_SECRET?: string;
  GOOGLE_SITE_VERIFICATION?: string;
  PAYMENT_RPC_OVERRIDE_URL?: string;
  FREE_QUOTA_INITIAL?: string;
  MAX_UPLOAD_BYTES?: string;
  MAX_IMAGE_DIM?: string;
  MAX_QUEUE_DEPTH?: string;
  DAILY_JOB_LIMIT?: string;
  JOB_TIMEOUT_SECONDS?: string;
  JOB_TTL_HOURS?: string;
  DOWNLOAD_TOKEN_TTL_SECONDS?: string;
  POLICY_REGION?: string;
  PAYMENT_MODE?: string;
  ALLOWED_PROXY_HOSTS?: string;
}

interface QualityPreset {
  enabled: boolean;
  status: 'active' | 'restricted' | 'coming_soon';
  labelEn: string;
  labelZh: string;
  estSec: number;
  steps: number;
  octreeResolution: number;
  numChunks: number;
  guidanceScale: number;
  targetFaceNum: number;
  maxNumView: number;
  mvResolution: number;
  textureSize: number;
  jpegQuality: number;
}
type QualityPresetsMap = Record<QualityTierId, QualityPreset>;

const DEFAULT_QUALITY_PRESETS: QualityPresetsMap = {
  fast: {
    enabled: true,
    status: 'active',
    labelEn: 'Fast',
    labelZh: '快速',
    estSec: 75,
    steps: 15,
    octreeResolution: 192,
    numChunks: 8000,
    guidanceScale: 5,
    targetFaceNum: 25000,
    maxNumView: 6,
    mvResolution: 512,
    textureSize: 1024,
    jpegQuality: 86,
  },
  standard: {
    enabled: false,
    status: 'coming_soon',
    labelEn: 'Standard',
    labelZh: '标准',
    estSec: 95,
    steps: 30,
    octreeResolution: 256,
    numChunks: 8000,
    guidanceScale: 5,
    targetFaceNum: 50000,
    maxNumView: 8,
    mvResolution: 768,
    textureSize: 2048,
    jpegQuality: 90,
  },
  high: {
    enabled: false,
    status: 'coming_soon',
    labelEn: 'High-Def',
    labelZh: '高清',
    estSec: 130,
    steps: 45,
    octreeResolution: 384,
    numChunks: 16000,
    guidanceScale: 5,
    targetFaceNum: 100000,
    maxNumView: 8,
    mvResolution: 768,
    textureSize: 4096,
    jpegQuality: 92,
  },
};

const USER_SESSION_COOKIE = 'mf_user_session';
const OAUTH_STATE_COOKIE = 'mf_oauth_state';
const ADMIN_COOKIE = 'mf_admin';

const BOT_UA_RE = /bot|crawler|spider|slurp|curl|wget|headless|uptime|pingdom|python-requests|go-http-client|monitoring|lighthouse|checkly|datadog/i;

function isSecureOrigin(req: Request): boolean {
  try {
    return new URL(req.url).protocol === 'https:';
  } catch {
    return true;
  }
}

function buildCookie(name: string, value: string, maxAgeSec: number, req: Request): string {
  const sec = isSecureOrigin(req) ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly${sec}; SameSite=Lax`;
}

function json(data: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  const h = new Headers(extraHeaders);
  h.set('Content-Type', 'application/json; charset=utf-8');
  h.set('Cache-Control', 'no-store');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'DENY');
  return new Response(JSON.stringify(data), { status, headers: h });
}

function redirect(location: string, cookies: string[] = []): Response {
  const h = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers: h });
}

function toBase64Url(bytes: Uint8Array): string {
  let str = '';
  for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(s: string): Uint8Array {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function randomToken(bytesLen = 32): string {
  const buf = new Uint8Array(bytesLen);
  crypto.getRandomValues(buf);
  return toBase64Url(buf);
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function signToken(payload: Record<string, unknown>, secret: string): Promise<string> {
  const data = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return `${data}.${toBase64Url(new Uint8Array(sig))}`;
}

async function verifyToken(token: string | undefined, secret: string): Promise<Record<string, unknown> | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  try {
    const key = await hmacKey(secret);
    const ok = await crypto.subtle.verify('HMAC', key, fromBase64Url(parts[1]), new TextEncoder().encode(parts[0]));
    if (!ok) return null;
    const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0]))) as Record<string, unknown>;
    if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function sha256Hex(buf: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Base64Url(str: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return toBase64Url(new Uint8Array(digest));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function isBearerMatch(req: Request, expected: string | undefined): boolean {
  if (!expected) return false;
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  return safeEqual(auth.slice(7).trim(), expected);
}

// Comma-separated list of trusted edge-proxy hostnames (e.g. ALLOWED_PROXY_HOSTS=studio.example.com).
// Set via the `ALLOWED_PROXY_HOSTS` Worker variable; empty by default so the public
// template never hardcodes a deployment-specific domain.
function getAllowedProxyHosts(env: Env): Set<string> {
  return new Set(
    (env.ALLOWED_PROXY_HOSTS || '')
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
  );
}

function isTrustedEdgeProxy(req: Request, env: Env): boolean {
  if (!env.EDGE_PROXY_SECRET) return false;
  const header = (req.headers.get('X-Edge-Proxy-Secret') || '').trim();
  if (!header) return false;
  return safeEqual(header, env.EDGE_PROXY_SECRET);
}

function getPublicOrigin(req: Request, env: Env): string {
  if (isTrustedEdgeProxy(req, env)) {
    const fwdHost = (req.headers.get('X-Forwarded-Host') || '').trim().toLowerCase().split(':')[0];
    if (getAllowedProxyHosts(env).has(fwdHost)) {
      return `https://${fwdHost}`;
    }
  }
  return new URL(req.url).origin;
}

function getClientIp(req: Request, env: Env): string {
  if (isTrustedEdgeProxy(req, env)) {
    const realIp = (req.headers.get('X-Real-Client-IP') || '').trim();
    if (realIp) return realIp;
  }
  return req.headers.get('CF-Connecting-IP') || 'unknown';
}

function getTerritory(req: Request, env: Env) {
  return resolveTerritory(req, isTrustedEdgeProxy(req, env));
}

function territoryDeniedResponse(reason: string): Response {
  return json(
    {
      code: 'TERRITORY_RESTRICTED',
      reason,
      error:
        reason === 'unknown_region'
          ? 'Your region could not be verified safely. This service is temporarily restricted for unknown regions due to model license compliance.'
          : 'This service and its generated 3D assets are unavailable in your region due to underlying model license restrictions.',
    },
    451,
  );
}

function isLikelyBot(req: Request): boolean {
  const ua = req.headers.get('User-Agent') || '';
  if (!ua || ua.length < 12) return true;
  return BOT_UA_RE.test(ua);
}

async function computeVisitorHash(req: Request, env: Env): Promise<string> {
  const ip = getClientIp(req, env);
  const ua = req.headers.get('User-Agent') || '';
  return (await sha256Hex(new TextEncoder().encode(`${ip}|${ua}|${env.SESSION_SECRET}`))).slice(0, 32);
}

async function computeIpHash(req: Request, env: Env): Promise<string> {
  const ip = getClientIp(req, env);
  return (await sha256Hex(new TextEncoder().encode(`${ip}|${env.SESSION_SECRET}`))).slice(0, 24);
}

function safeParseJson(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function startOfUtcDayMs(ts = Date.now()): number {
  const d = new Date(ts);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

// --- In-isolate caches & throttles (pure read acceleration) ---
let lastSweepAt = 0;
let pricingCache: { at: number; payload: Record<string, unknown> } | null = null;
const PRICING_CACHE_TTL_MS = 8000;

function invalidatePricingCache(): void {
  pricingCache = null;
}

// --- Settings helpers ---
async function getAllSettingsMap(env: Env): Promise<Record<string, string>> {
  const rows = (
    await env.DB.prepare('SELECT key, value FROM app_settings').all<{ key: string; value: string }>()
  ).results || [];
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

function parseOperationalLimitsFromMap(map: Record<string, string>, env: Env) {
  const freeQuotaDefault = Math.max(0, Math.min(50, Number(map.free_quota_default ?? env.FREE_QUOTA_INITIAL ?? '3') || 3));
  const maxQueueDepth = Math.max(1, Math.min(50, Number(map.max_queue_depth ?? env.MAX_QUEUE_DEPTH ?? '10') || 10));
  const dailyJobLimit = Math.max(1, Math.min(1000, Number(map.daily_job_limit ?? env.DAILY_JOB_LIMIT ?? '50') || 50));
  const publicRegistrationEnabled = (map.public_registration_enabled ?? '1') === '1';
  return { freeQuotaDefault, maxQueueDepth, dailyJobLimit, publicRegistrationEnabled };
}

function parseQualityPresetsFromMap(map: Record<string, string>): QualityPresetsMap {
  const raw = map.quality_presets_json || '';
  if (!raw) return DEFAULT_QUALITY_PRESETS;
  try {
    const parsed = JSON.parse(raw) as Partial<QualityPresetsMap>;
    return {
      fast: { ...DEFAULT_QUALITY_PRESETS.fast, ...(parsed.fast || {}) },
      standard: { ...DEFAULT_QUALITY_PRESETS.standard, ...(parsed.standard || {}) },
      high: { ...DEFAULT_QUALITY_PRESETS.high, ...(parsed.high || {}) },
    };
  } catch {
    return DEFAULT_QUALITY_PRESETS;
  }
}

async function getSetting(env: Env, key: string, fallback: string): Promise<string> {
  const row = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? fallback;
}

async function setSetting(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(key, value, Date.now()).run();
}

async function getIntakeEnabled(env: Env): Promise<boolean> {
  return (await getSetting(env, 'intake_enabled', '0')) === '1';
}

async function getWorkerDesiredState(env: Env): Promise<'running' | 'stopped'> {
  const v = await getSetting(env, 'worker_desired_state', 'running');
  return v === 'stopped' ? 'stopped' : 'running';
}

async function getOperationalLimits(env: Env) {
  const freeQuotaDefault = Math.max(0, Math.min(50, Number(await getSetting(env, 'free_quota_default', env.FREE_QUOTA_INITIAL || '3')) || 3));
  const maxQueueDepth = Math.max(1, Math.min(50, Number(await getSetting(env, 'max_queue_depth', env.MAX_QUEUE_DEPTH || '10')) || 10));
  const dailyJobLimit = Math.max(1, Math.min(1000, Number(await getSetting(env, 'daily_job_limit', env.DAILY_JOB_LIMIT || '50')) || 50));
  const publicRegistrationEnabled = (await getSetting(env, 'public_registration_enabled', '1')) === '1';
  return { freeQuotaDefault, maxQueueDepth, dailyJobLimit, publicRegistrationEnabled };
}

async function getQualityPresets(env: Env): Promise<QualityPresetsMap> {
  const raw = await getSetting(env, 'quality_presets_json', '');
  if (!raw) return DEFAULT_QUALITY_PRESETS;
  try {
    const parsed = JSON.parse(raw) as Partial<QualityPresetsMap>;
    return {
      fast: { ...DEFAULT_QUALITY_PRESETS.fast, ...(parsed.fast || {}) },
      standard: { ...DEFAULT_QUALITY_PRESETS.standard, ...(parsed.standard || {}) },
      high: { ...DEFAULT_QUALITY_PRESETS.high, ...(parsed.high || {}) },
    };
  } catch {
    return DEFAULT_QUALITY_PRESETS;
  }
}

function getPublicQualityTiers(presets: QualityPresetsMap) {
  return (['fast', 'standard', 'high'] as QualityTierId[]).map((id) => ({
    id,
    labelEn: presets[id].labelEn,
    labelZh: presets[id].labelZh,
    status: presets[id].status,
    enabled: Boolean(presets[id].enabled),
    estSec: Number(presets[id].estSec || 90),
  }));
}

function computeServiceStatus(intakeEnabled: boolean, workerOnline: boolean, queueDepth: number, busyWorkers: number): 'available' | 'busy' | 'maintenance' {
  if (!intakeEnabled || !workerOnline) return 'maintenance';
  if (queueDepth > 0 || busyWorkers > 0) return 'busy';
  return 'available';
}

// --- JWKS cache for Google OIDC RS256 ID token verification ---
interface JwkKey {
  kty: string;
  kid?: string;
  alg?: string;
  n?: string;
  e?: string;
  use?: string;
}
const jwksCache = new Map<string, { fetchedAt: number; keys: JwkKey[] }>();

async function getGoogleJwks(jwksUri: string, forceRefresh = false): Promise<JwkKey[]> {
  const cached = jwksCache.get(jwksUri);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 3600_000) {
    return cached.keys;
  }
  const r = await fetch(jwksUri, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`JWKS fetch failed: HTTP ${r.status}`);
  const data = (await r.json()) as { keys?: JwkKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(jwksUri, { fetchedAt: Date.now(), keys });
  return keys;
}

async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string,
  expectedNonce: string,
  jwksUri: string,
): Promise<{ sub: string; email: string; emailVerified: boolean; name: string; picture: string }> {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('Malformed id_token');
  const header = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0]))) as { alg?: string; kid?: string };
  const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1]))) as Record<string, unknown>;
  if (header.alg !== 'RS256') throw new Error(`Unsupported id_token alg: ${header.alg}`);

  let keys = await getGoogleJwks(jwksUri, false);
  let jwk = keys.find((k) => k.kid && k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) {
    keys = await getGoogleJwks(jwksUri, true);
    jwk = keys.find((k) => k.kid && k.kid === header.kid && k.kty === 'RSA');
  }
  if (!jwk) throw new Error('Matching JWKS signing key not found');

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk as JsonWebKey,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const sig = fromBase64Url(parts[2]);
  const validSig = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, sig, signingInput);
  if (!validSig) throw new Error('Invalid id_token RS256 signature');

  const iss = String(payload.iss || '');
  const isLocalTestJwks = jwksUri.startsWith('http://127.0.0.1') || jwksUri.startsWith('http://localhost');
  if (!isLocalTestJwks && iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') {
    throw new Error(`Invalid issuer: ${iss}`);
  }
  if (String(payload.aud || '') !== expectedClientId) {
    throw new Error('Invalid audience');
  }
  const expMs = Number(payload.exp || 0) * 1000;
  if (!expMs || Date.now() > expMs + 30_000) {
    throw new Error('id_token expired');
  }
  if (expectedNonce && String(payload.nonce || '') !== expectedNonce) {
    throw new Error('Invalid nonce');
  }
  const sub = String(payload.sub || '').trim();
  if (!sub) throw new Error('Missing sub claim');
  const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
  if (!emailVerified) throw new Error('Google email not verified');

  return {
    sub,
    email: String(payload.email || '').trim().toLowerCase(),
    emailVerified,
    name: String(payload.name || payload.email || 'User').slice(0, 80),
    picture: String(payload.picture || '').slice(0, 400),
  };
}

// --- Auth & RBAC helpers ---
interface UserRow {
  id: string;
  google_sub: string;
  email: string | null;
  email_verified: number;
  display_name: string | null;
  avatar_url: string | null;
  role: string;
  is_internal: number;
  is_banned: number;
  free_limit: number;
  free_remaining: number;
  free_reserved: number;
  free_reset_month?: string | null;
  membership_tier?: string | null;
  membership_credits_limit?: number | null;
  membership_credits_remaining?: number | null;
  membership_credits_reserved?: number | null;
  membership_expires_at?: number | null;
  membership_pricing_version?: number | null;
  topup_balance_micro?: number | null;
  topup_reserved_micro?: number | null;
  created_at: number;
  updated_at: number;
  last_login_at: number;
}

async function getCurrentUser(req: Request, env: Env): Promise<{ user: UserRow; sessionId: string } | null> {
  const cookies = parseCookies(req.headers.get('Cookie'));
  const tok = cookies[USER_SESSION_COOKIE];
  if (!tok) return null;
  const payload = await verifyToken(tok, env.SESSION_SECRET);
  if (!payload || typeof payload.sid !== 'string' || typeof payload.uid !== 'string') return null;

  const sRow = await env.DB.prepare(
    `SELECT * FROM user_sessions WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?`,
  ).bind(payload.sid, payload.uid, Date.now()).first();
  if (!sRow) return null;

  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(payload.uid).first<UserRow>();
  if (!user) return null;
  return { user, sessionId: payload.sid };
}

async function isAdminAuthorized(req: Request, env: Env): Promise<boolean> {
  if (isBearerMatch(req, env.ADMIN_TOKEN)) return true;
  const cookies = parseCookies(req.headers.get('Cookie'));
  const payload = await verifyToken(cookies[ADMIN_COOKIE], env.SESSION_SECRET);
  return payload?.role === 'admin';
}

async function requireAdmin(req: Request, env: Env): Promise<Response | null> {
  if (await isAdminAuthorized(req, env)) return null;
  const current = await getCurrentUser(req, env);
  if (current) {
    return json({ code: 'ADMIN_REQUIRED', error: 'Administrator privileges required.' }, 403);
  }
  return json({ code: 'ADMIN_UNAUTHORIZED', error: 'Admin sign-in required.' }, 401);
}

// --- Storage relay & safety helpers ---
async function relayFetch(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  const base = env.RELAY_STORAGE_URL.replace(/\/+$/, '');
  const h = new Headers(init.headers);
  h.set('Authorization', `Bearer ${env.RELAY_STORAGE_SECRET}`);
  return fetch(`${base}${path}`, { ...init, headers: h });
}

async function checkAndLogIpLimit(env: Env, ipHash: string, eventType: string, limit: number, windowMs: number): Promise<boolean> {
  const cutoff = Date.now() - windowMs;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM rate_limit_events WHERE ip_hash = ? AND event_type = ? AND created_at > ?`,
  ).bind(ipHash, eventType, cutoff).first<{ cnt: number }>();
  if (Number(row?.cnt || 0) >= limit) return false;
  await env.DB.prepare(`INSERT INTO rate_limit_events (id, ip_hash, event_type, created_at) VALUES (?, ?, ?, ?)`)
    .bind(`rl_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`, ipHash, eventType, Date.now()).run();
  return true;
}

async function logModEvent(env: Env, p: { sessionId?: string | null; stage: string; decision: string; category?: string | null; reasonCode?: string | null }) {
  const id = `mod_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await env.DB.prepare(
    `INSERT INTO moderation_events (id, session_id, stage, decision, category, reason_code, policy_region, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, p.sessionId || null, p.stage, p.decision, p.category || null, p.reasonCode || null, env.POLICY_REGION || 'sg_strict', Date.now()).run();
}

function validateImageBytes(bytes: Uint8Array, maxBytes: number, maxDim: number): { ok: boolean; code?: string; error?: string; ext?: string } {
  if (bytes.length < 64) return { ok: false, code: 'IMAGE_TOO_SMALL', error: 'Image is empty or too small.' };
  if (bytes.length > maxBytes) return { ok: false, code: 'IMAGE_TOO_LARGE', error: `Image exceeds ${Math.round(maxBytes / 1048576)} MB limit.` };
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let ext: string | null = null;
  let w = 0;
  let h = 0;

  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    ext = 'png';
    w = dv.getUint32(16, false);
    h = dv.getUint32(20, false);
  } else if (bytes.length >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    ext = 'jpg';
    let off = 2;
    while (off + 9 < bytes.length) {
      if (bytes[off] !== 0xff) { off++; continue; }
      const marker = bytes[off + 1];
      if (marker === 0xd8 || marker === 0xd9) { off += 2; continue; }
      const len = dv.getUint16(off + 2, false);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)) {
        h = dv.getUint16(off + 5, false);
        w = dv.getUint16(off + 7, false);
        break;
      }
      off += 2 + Math.max(len, 2);
    }
  } else if (bytes.length >= 30 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    ext = 'webp';
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X') {
      w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    }
  } else {
    return { ok: false, code: 'UNSUPPORTED_IMAGE_FORMAT', error: 'Only valid PNG, JPEG, and WebP images are accepted.' };
  }

  if (w > 0 && h > 0) {
    if (w < 64 || h < 64) return { ok: false, code: 'IMAGE_DIMENSIONS_TOO_SMALL', error: 'Image must be at least 64×64 px.' };
    if (w > maxDim || h > maxDim || w * h > 16_777_216) return { ok: false, code: 'IMAGE_DIMENSIONS_TOO_LARGE', error: `Image exceeds max ${maxDim}×${maxDim} px.` };
  }
  return { ok: true, ext: ext! };
}

// --- Quota helpers (account-scoped, idempotent across free/membership/topup) ---
async function refundQuota(env: Env, job: Record<string, unknown>): Promise<void> {
  await refundJobQuota(env.DB, job, Date.now());
}

async function commitQuota(env: Env, job: Record<string, unknown>): Promise<void> {
  await commitJobQuota(env.DB, job, Date.now());
}

async function sweepTimedOutJobs(env: Env): Promise<number> {
  const timeoutMs = Number(env.JOB_TIMEOUT_SECONDS || 420) * 1000;
  const now = Date.now();
  const stale = (
    await env.DB.prepare(
      `SELECT * FROM jobs WHERE status = 'processing' AND COALESCE(heartbeat_at, claimed_at, created_at) < ? LIMIT 10`,
    ).bind(now - timeoutMs).all()
  ).results as Record<string, unknown>[];

  let count = 0;
  for (const job of stale) {
    const res = await env.DB.prepare(
      `UPDATE jobs SET status = 'timed_out', error_code = 'WORKER_TIMEOUT', error_message = 'Generation timed out. Quota refunded automatically.', completed_at = ? WHERE id = ? AND status = 'processing'`,
    ).bind(now, job.id).run();
    if (res.meta.changes === 1) {
      await refundQuota(env, job);
      count += 1;
    }
  }
  return count;
}

function serializeUser(u: UserRow) {
  const now = Date.now();
  const memActive = Boolean(u.membership_tier && u.membership_tier !== 'free') && Number(u.membership_expires_at || 0) > now;
  const topupMicro = Math.max(0, Number(u.topup_balance_micro || 0));
  return {
    id: u.id,
    email: u.email,
    displayName: u.display_name || u.email || 'User',
    avatarUrl: u.avatar_url || null,
    role: u.role,
    isInternal: Boolean(u.is_internal),
    isBanned: Boolean(u.is_banned),
    freeLimit: Number(u.free_limit ?? 3),
    freeRemaining: Number(u.free_remaining ?? 0),
    freeReserved: Number(u.free_reserved ?? 0),
    freeResetMonth: u.free_reset_month || getUtcMonthKey(now),
    freeNextResetAt: getNextUtcMonthResetMs(now),
    membershipTier: memActive ? String(u.membership_tier) : 'free',
    membershipCreditsLimit: memActive ? Number(u.membership_credits_limit || 0) : 0,
    membershipCreditsRemaining: memActive ? Number(u.membership_credits_remaining || 0) : 0,
    membershipCreditsReserved: memActive ? Number(u.membership_credits_reserved || 0) : 0,
    membershipExpiresAt: memActive ? Number(u.membership_expires_at || 0) : null,
    membershipPricingVersion: memActive ? Number(u.membership_pricing_version || 1) : null,
    topupBalanceMicro: topupMicro,
    topupBalanceFormatted: formatMicro(topupMicro),
    topupReservedMicro: Math.max(0, Number(u.topup_reserved_micro || 0)),
    createdAt: Number(u.created_at || 0),
    lastLoginAt: Number(u.last_login_at || 0),
  };
}

function serializeJob(j: Record<string, unknown>, queuePosition = 0) {
  let meshStats = null;
  if (typeof j.mesh_stats_json === 'string' && j.mesh_stats_json) {
    try { meshStats = JSON.parse(j.mesh_stats_json); } catch { meshStats = null; }
  }
  const created = Number(j.created_at || 0);
  const claimed = j.claimed_at ? Number(j.claimed_at) : null;
  const completed = j.completed_at ? Number(j.completed_at) : null;
  const removed = Boolean(j.takedown_at);
  return {
    id: j.id,
    status: j.status,
    quotaSource: j.quota_source,
    creditCost: Number(j.credit_cost ?? 1),
    amountMicroCost: Number(j.amount_micro_cost ?? 0),
    refundedAt: j.refunded_at ? Number(j.refunded_at) : null,
    entitlement: j.entitlement,
    queuePosition,
    qualityTier: j.quality_tier || 'fast',
    errorCode: j.error_code || null,
    errorMessage: j.error_message || null,
    meshStats,
    removed,
    inputThumbUrl: !removed && (!j.expires_at || Number(j.expires_at) > Date.now()) ? `/api/jobs/${j.id}/input-thumb` : null,
    previewUrl: j.status === 'succeeded' && !removed ? `/api/jobs/${j.id}/preview` : null,
    fullViewUrl: j.status === 'succeeded' && j.entitlement === 'unlocked' && !removed ? `/api/jobs/${j.id}/full-view` : null,
    previewSize: j.preview_size || null,
    fullSize: j.entitlement === 'unlocked' ? j.full_size || null : null,
    hasFullAsset: j.status === 'succeeded' && Boolean(j.full_size) && !removed,
    createdAt: created,
    claimedAt: claimed,
    completedAt: completed,
    expiresAt: j.expires_at ? Number(j.expires_at) : null,
    elapsedSec: completed ? Number(((completed - created) / 1000).toFixed(1)) : Number(((Date.now() - created) / 1000).toFixed(1)),
    processingSec: completed && claimed ? Number(((completed - claimed) / 1000).toFixed(1)) : null,
  };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const { pathname } = url;
    const method = req.method.toUpperCase();
    const maxUploadBytes = Number(env.MAX_UPLOAD_BYTES || 10 * 1024 * 1024);
    const maxImageDim = Number(env.MAX_IMAGE_DIM || 4096);
    const dlTtlSec = Number(env.DOWNLOAD_TOKEN_TTL_SECONDS || 120);
    const googleOAuthConfigured = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

    try {
      // --- GOOGLE SEARCH CONSOLE HTML FILE VERIFICATION ---
      if (method === 'GET' && env.GOOGLE_SITE_VERIFICATION) {
        const verFile = env.GOOGLE_SITE_VERIFICATION.trim().replace(/^\/+/, '');
        if (verFile && pathname === `/${verFile}`) {
          return new Response(`google-site-verification: ${verFile}`, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
          });
        }
      }

      // --- GOOGLE OAUTH 2.0 + OIDC PKCE ---
      if (method === 'GET' && pathname === '/api/auth/google/start') {
        if (!googleOAuthConfigured) {
          const wantsHtml = (req.headers.get('Accept') || '').includes('text/html');
          if (wantsHtml) {
            return redirect('/?auth_error=oauth_not_configured');
          }
          return json({ code: 'GOOGLE_OAUTH_NOT_CONFIGURED', error: 'Google Sign-In credentials are not configured yet.' }, 503);
        }
        const limits = await getOperationalLimits(env);
        if (!limits.publicRegistrationEnabled) {
          return redirect('/?auth_error=registration_closed');
        }

        const state = randomToken(32);
        const nonce = randomToken(24);
        const codeVerifier = randomToken(48);
        const codeChallenge = await sha256Base64Url(codeVerifier);
        const now = Date.now();
        const returnTo = '/';

        await env.DB.prepare(
          `INSERT INTO oauth_states (state, code_verifier, nonce, return_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
        ).bind(state, codeVerifier, nonce, returnTo, now, now + 10 * 60 * 1000).run();
        // Lazy cleanup of expired oauth states
        await env.DB.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(now).run().catch(() => {});

        const redirectUri = env.GOOGLE_REDIRECT_URI || `${getPublicOrigin(req, env)}/api/auth/google/callback`;
        const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        authUrl.searchParams.set('client_id', env.GOOGLE_CLIENT_ID!);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', 'openid email profile');
        authUrl.searchParams.set('state', state);
        authUrl.searchParams.set('nonce', nonce);
        authUrl.searchParams.set('code_challenge', codeChallenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        authUrl.searchParams.set('prompt', 'select_account');

        return redirect(authUrl.toString(), [buildCookie(OAUTH_STATE_COOKIE, state, 600, req)]);
      }

      if (method === 'GET' && pathname === '/api/auth/google/callback') {
        const clearStateCookie = buildCookie(OAUTH_STATE_COOKIE, '', 0, req);
        if (!googleOAuthConfigured) {
          return redirect('/?auth_error=oauth_not_configured', [clearStateCookie]);
        }
        const oauthErr = url.searchParams.get('error');
        if (oauthErr) {
          return redirect('/?auth_error=oauth_cancelled', [clearStateCookie]);
        }
        const code = url.searchParams.get('code') || '';
        const state = url.searchParams.get('state') || '';
        const cookies = parseCookies(req.headers.get('Cookie'));
        const cookieState = cookies[OAUTH_STATE_COOKIE] || '';
        if (!code || !state || !cookieState || !safeEqual(state, cookieState)) {
          return redirect('/?auth_error=invalid_state', [clearStateCookie]);
        }

        const stored = await env.DB.prepare(
          'SELECT * FROM oauth_states WHERE state = ?',
        ).bind(state).first<{ state: string; code_verifier: string; nonce: string; return_to: string | null; expires_at: number }>();
        // Immediately consume (single-use state)
        await env.DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();
        if (!stored || stored.expires_at < Date.now()) {
          return redirect('/?auth_error=state_expired', [clearStateCookie]);
        }

        const redirectUri = env.GOOGLE_REDIRECT_URI || `${getPublicOrigin(req, env)}/api/auth/google/callback`;
        const tokenEndpoint = env.GOOGLE_TOKEN_ENDPOINT || 'https://oauth2.googleapis.com/token';
        const jwksUri = env.GOOGLE_JWKS_URI || 'https://www.googleapis.com/oauth2/v3/certs';

        const tokenRes = await fetch(tokenEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: env.GOOGLE_CLIENT_ID!,
            client_secret: env.GOOGLE_CLIENT_SECRET!,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
            code_verifier: stored.code_verifier,
          }).toString(),
          signal: AbortSignal.timeout(10000),
        });
        const tokenJson = (await tokenRes.json().catch(() => null)) as { id_token?: string } | null;
        if (!tokenRes.ok || !tokenJson?.id_token) {
          return redirect('/?auth_error=token_exchange_failed', [clearStateCookie]);
        }

        let claims;
        try {
          claims = await verifyGoogleIdToken(tokenJson.id_token, env.GOOGLE_CLIENT_ID!, stored.nonce, jwksUri);
        } catch (err) {
          console.error('[oauth verify error]', err instanceof Error ? err.message : String(err));
          return redirect('/?auth_error=invalid_id_token', [clearStateCookie]);
        }

        const now = Date.now();
        const limits = await getOperationalLimits(env);
        const pricing = await getCurrentPricing(env.DB);
        const freeMonthly = pricing.config.freeMonthlyFast;
        const currentMonth = getUtcMonthKey(now);
        let user = await env.DB.prepare('SELECT * FROM users WHERE google_sub = ?').bind(claims.sub).first<UserRow>();
        if (!user) {
          if (!limits.publicRegistrationEnabled) {
            return redirect('/?auth_error=registration_closed', [clearStateCookie]);
          }
          const uid = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
          await env.DB.prepare(
            `INSERT INTO users (id, google_sub, email, email_verified, display_name, avatar_url, role, is_internal, is_banned, free_limit, free_remaining, free_reserved, free_reset_month, created_at, updated_at, last_login_at)
             VALUES (?, ?, ?, ?, ?, ?, 'user', 0, 0, ?, ?, 0, ?, ?, ?, ?)`,
          ).bind(
            uid,
            claims.sub,
            claims.email,
            claims.emailVerified ? 1 : 0,
            claims.name,
            claims.picture,
            freeMonthly,
            freeMonthly,
            currentMonth,
            now,
            now,
            now,
          ).run();
          user = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(uid).first<UserRow>())!;
        } else {
          await env.DB.prepare(
            `UPDATE users SET email = ?, email_verified = ?, display_name = ?, avatar_url = ?, last_login_at = ?, updated_at = ? WHERE id = ?`,
          ).bind(claims.email, claims.emailVerified ? 1 : 0, claims.name, claims.picture, now, now, user.id).run();
          user = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<UserRow>())!;
          user = await syncUserEntitlements(env.DB, user, freeMonthly, now);
        }

        if (user.is_banned === 1) {
          return redirect('/?auth_error=account_banned', [clearStateCookie]);
        }

        if (user.is_internal === 1) {
          const vHash = await computeVisitorHash(req, env);
          await env.DB.prepare(
            `INSERT INTO visitor_pings (visitor_hash, first_seen_at, last_seen_at, page_views, is_tester, is_internal, last_device)
             VALUES (?, ?, ?, 1, 1, 1, 'desktop')
             ON CONFLICT(visitor_hash) DO UPDATE SET is_internal = 1, is_tester = 1, last_seen_at = excluded.last_seen_at`,
          ).bind(vHash, now, now).run().catch(() => {});
        }

        const sid = `us_${crypto.randomUUID().replace(/-/g, '')}`;
        const ttlMs = 30 * 86400 * 1000;
        await env.DB.prepare(
          `INSERT INTO user_sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
        ).bind(sid, user.id, now, now + ttlMs).run();

        const signedSession = await signToken({ sid, uid: user.id, exp: now + ttlMs }, env.SESSION_SECRET);
        return redirect(stored.return_to || '/', [
          clearStateCookie,
          buildCookie(USER_SESSION_COOKIE, signedSession, 30 * 86400, req),
        ]);
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const current = await getCurrentUser(req, env);
        if (!current) {
          return json({
            authenticated: false,
            googleOAuthConfigured,
            user: null,
            recentJobs: [],
          });
        }
        const pricing = await getCurrentPricing(env.DB);
        const syncedUser = await syncUserEntitlements(env.DB, current.user, pricing.config.freeMonthlyFast);
        const nowMe = Date.now();
        if (nowMe - Number(syncedUser.last_login_at || 0) > 15 * 60 * 1000) {
          await env.DB.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?')
            .bind(nowMe, nowMe, syncedUser.id).run().catch(() => {});
          syncedUser.last_login_at = nowMe;
          syncedUser.updated_at = nowMe;
        }
        const jobs = await env.DB.prepare(
          'SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 30',
        ).bind(syncedUser.id).all();
        return json({
          authenticated: true,
          googleOAuthConfigured,
          user: serializeUser(syncedUser),
          recentJobs: ((jobs.results || []) as Record<string, unknown>[]).map((j) => serializeJob(j)),
        });
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const current = await getCurrentUser(req, env);
        if (current) {
          await env.DB.prepare('UPDATE user_sessions SET revoked_at = ? WHERE id = ?')
            .bind(Date.now(), current.sessionId).run().catch(() => {});
        }
        return json({ ok: true }, 200, { 'Set-Cookie': buildCookie(USER_SESSION_COOKIE, '', 0, req) });
      }

      // --- PRIVACY-PRESERVING ANALYTICS (REAL VS INTERNAL) ---
      if (method === 'POST' && pathname === '/api/analytics/visit') {
        if (isLikelyBot(req)) {
          return json({ ok: true, filtered: true });
        }
        const body = (await req.json().catch(() => ({}))) as { device?: string };
        const device = body.device === 'mobile' ? 'mobile' : 'desktop';
        const vHash = await computeVisitorHash(req, env);
        const current = await getCurrentUser(req, env);
        const admin = await isAdminAuthorized(req, env);
        const isInternal = admin || current?.user.is_internal === 1 ? 1 : 0;
        const now = Date.now();
        await env.DB.prepare(
          `INSERT INTO visitor_pings (visitor_hash, first_seen_at, last_seen_at, page_views, is_tester, is_internal, last_device)
           VALUES (?, ?, ?, 1, ?, ?, ?)
           ON CONFLICT(visitor_hash) DO UPDATE SET
             last_seen_at = excluded.last_seen_at,
             page_views = page_views + 1,
             is_tester = MAX(is_tester, excluded.is_tester),
             is_internal = MAX(is_internal, excluded.is_internal),
             last_device = excluded.last_device`,
        ).bind(vHash, now, now, isInternal, isInternal, device).run();
        return json({ ok: true, filtered: false });
      }

      if (method === 'POST' && pathname === '/api/analytics/sample-download') {
        const id = `dl_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const current = await getCurrentUser(req, env);
        const admin = await isAdminAuthorized(req, env);
        await env.DB.prepare(
          `INSERT INTO download_events (id, job_id, session_id, asset_type, created_at) VALUES (?, NULL, ?, 'sample_pbr', ?)`,
        ).bind(id, current?.user.id || (admin ? '__admin__' : null), Date.now()).run();
        return json({ ok: true });
      }

      // --- PUBLIC HEALTH & STATUS (NO HARDWARE / MODEL / RAW PARAM NOISE) ---
      if (method === 'GET' && pathname === '/api/health') {
        const now = Date.now();
        if (now - lastSweepAt > 60_000) {
          lastSweepAt = now;
          await sweepTimedOutJobs(env).catch(() => {});
        }
        const todayStart = startOfUtcDayMs(now);
        const [settingsMap, pricing, qRow, todayRow, wRes] = await Promise.all([
          getAllSettingsMap(env),
          getCurrentPricing(env.DB),
          env.DB.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('queued','processing')`).first<{ cnt: number }>(),
          env.DB.prepare(
            `SELECT COUNT(*) AS cnt FROM jobs WHERE created_at >= ? AND status NOT IN ('failed','cancelled','timed_out')`,
          ).bind(todayStart).first<{ cnt: number }>(),
          env.DB.prepare('SELECT status FROM workers WHERE last_heartbeat_at > ?').bind(now - 25000).all<{ status: string }>(),
        ]);
        const limits = parseOperationalLimitsFromMap(settingsMap, env);
        const wRows = wRes.results || [];
        const workerOnline = wRows.length > 0;
        const busyWorkers = wRows.filter((w) => w.status === 'busy' || w.status === 'yielding_gpu').length;
        const intakeEnabled = (settingsMap.intake_enabled ?? '0') === '1';
        const queueDepth = Number(qRow?.cnt || 0);
        const dailyJobsUsed = Number(todayRow?.cnt || 0);
        const serviceStatus = computeServiceStatus(intakeEnabled, workerOnline, queueDepth, busyWorkers);
        const presets = parseQualityPresetsFromMap(settingsMap);
        const territory = getTerritory(req, env);
        const paymentMode = settingsMap.payment_mode ?? 'mainnet_live';
        const livePaymentsEnabled = paymentMode === 'mainnet_live';
        const netCfg = await getPaymentNetworksConfig(env.DB, env.PAYMENT_RPC_OVERRIDE_URL, settingsMap.payment_networks_config_json ?? null);

        return json({
          ok: true,
          timestamp: now,
          serviceStatus,
          workerOnline,
          intakeEnabled,
          publicGenerationEnabled: limits.publicRegistrationEnabled,
          googleOAuthConfigured,
          paymentsEnabled: livePaymentsEnabled,
          mainnetPaymentsEnabled: livePaymentsEnabled,
          supportedChains: Object.keys(netCfg.chains),
          qualityTiers: getPublicQualityTiers(presets).map((tier) => ({
            ...tier,
            creditCost: pricing.config.tierCredits[tier.id],
            singlePayFormatted:
              tier.id === 'fast'
                ? null
                : formatMicro(tier.id === 'high' ? pricing.config.singlePayMicro.high : pricing.config.singlePayMicro.standard),
          })),
          queueDepth,
          maxQueueDepth: limits.maxQueueDepth,
          dailyLimitReached: dailyJobsUsed >= limits.dailyJobLimit,
          territoryRestricted: territory.restricted,
          territoryReason: territory.reason,
          config: {
            freeQuotaInitial: pricing.config.freeMonthlyFast,
            freeResetPolicy: 'utc_monthly_non_cumulative',
            maxUploadBytes,
            maxImageDim,
            maxQueueDepth: limits.maxQueueDepth,
            stage1NoHumanPhotos: true,
          },
        }, 200, { 'Vary': 'X-Real-Client-Country, CF-IPCountry' });
      }

      // --- PUBLIC PRICING & CAPACITY (USDT / USDC ONLY; ZERO INTERNAL HARDWARE DETAILS OR OWNER ADDRESS) ---
      if (method === 'GET' && pathname === '/api/pricing') {
        const territory = getTerritory(req, env);
        const now = Date.now();
        if (pricingCache && now - pricingCache.at < PRICING_CACHE_TTL_MS) {
          return json(
            {
              ...pricingCache.payload,
              territoryRestricted: territory.restricted,
              territoryReason: territory.reason,
            },
            200,
            { 'Vary': 'X-Real-Client-Country, CF-IPCountry' },
          );
        }

        const [settingsMap, pricing, qRow] = await Promise.all([
          getAllSettingsMap(env),
          getCurrentPricing(env.DB),
          env.DB.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('queued','processing')`).first<{ cnt: number }>(),
        ]);
        const limits = parseOperationalLimitsFromMap(settingsMap, env);
        const [capacity, netCfg] = await Promise.all([
          computeCapacityState(env.DB, pricing.config, limits.dailyJobLimit, now, settingsMap),
          getPaymentNetworksConfig(env.DB, env.PAYMENT_RPC_OVERRIDE_URL, settingsMap.payment_networks_config_json ?? null),
        ]);
        const paymentMode = settingsMap.payment_mode ?? 'mainnet_live';
        const livePaymentsEnabled = paymentMode === 'mainnet_live';
        const presets = parseQualityPresetsFromMap(settingsMap);

        const payload = {
          version: pricing.version,
          effectiveFrom: pricing.effectiveFrom,
          currencyOptions: pricing.config.currencyOptions,
          fiatCardSupported: false,
          freeMonthlyFast: pricing.config.freeMonthlyFast,
          nextUtcResetAt: getNextUtcMonthResetMs(now),
          tierCredits: pricing.config.tierCredits,
          tierEstSec: {
            fast: presets.fast.estSec,
            standard: presets.standard.estSec,
            high: presets.high.estSec,
          },
          plans: (['plus', 'pro', 'ultra'] as PlanCode[]).map((code) => {
            const p = pricing.config.plans[code];
            const av = capacity.plans[code];
            return {
              code,
              nameEn: p.nameEn,
              nameZh: p.nameZh,
              priceMicro: p.priceMicro,
              priceFormatted: formatMicro(p.priceMicro),
              durationDays: p.durationDays,
              credits: p.credits,
              limited: p.limited,
              maxGenerations: {
                fast: Math.floor(p.credits / pricing.config.tierCredits.fast),
                standard: Math.floor(p.credits / pricing.config.tierCredits.standard),
                high: Math.floor(p.credits / pricing.config.tierCredits.high),
              },
              available: av.available,
              soldOut: av.soldOut,
              soldOutReason: av.reason,
            };
          }),
          singlePay: {
            standard: {
              priceMicro: pricing.config.singlePayMicro.standard,
              priceFormatted: formatMicro(pricing.config.singlePayMicro.standard),
            },
            high: {
              priceMicro: pricing.config.singlePayMicro.high,
              priceFormatted: formatMicro(pricing.config.singlePayMicro.high),
            },
          },
          topupPacks: pricing.config.topupPacks.map((tp) => ({
            ...tp,
            priceFormatted: formatMicro(tp.priceMicro),
            available: capacity.topupAvailable,
          })),
          capacity: {
            cap30dCredits: capacity.effectiveCap,
            remainingSellableCredits: capacity.remainingSellableCredits,
            ultraActiveLimit: capacity.ultraActiveLimit,
            ultraSlotsRemaining: Math.max(0, capacity.ultraActiveLimit - (capacity.activeUltraCount + capacity.pendingUltraOrders)),
            queueDepth: Number(qRow?.cnt || 0),
            maxQueueDepth: limits.maxQueueDepth,
          },
          paymentStatus: {
            mode: livePaymentsEnabled ? 'mainnet_live' : 'paused',
            livePaymentsEnabled,
            chains: Object.values(netCfg.chains).map((c) => ({
              chainId: c.chainId,
              chainIdDecimal: c.chainIdDecimal,
              chainName: c.chainName,
              shortName: c.shortName,
              nativeCurrency: c.nativeCurrency,
              rpcUrls: c.rpcUrls,
              explorerUrl: c.explorerUrl,
              minConfirmations: c.minConfirmations,
              tokens: c.tokens,
            })),
          },
        };
        pricingCache = { at: now, payload };

        return json({
          ...payload,
          territoryRestricted: territory.restricted,
          territoryReason: territory.reason,
        }, 200, { 'Vary': 'X-Real-Client-Country, CF-IPCountry' });
      }

      // --- COPYRIGHT / ABUSE / COMPLAINT REPORT ---
      if (method === 'POST' && pathname === '/api/reports') {
        const current = await getCurrentUser(req, env);
        const body = (await req.json().catch(() => ({}))) as { jobId?: string; reportType?: string; description?: string; contact?: string };
        const desc = String(body.description || '').trim();
        if (desc.length < 10) return json({ code: 'INVALID_REPORT', error: 'Please provide at least 10 characters of detail.' }, 400);
        const id = `rpt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        await env.DB.prepare(
          `INSERT INTO abuse_reports (id, session_id, job_id, report_type, description, contact, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
        ).bind(
          id,
          current?.user.id || null,
          body.jobId?.slice(0, 40) || null,
          String(body.reportType || 'copyright').slice(0, 40),
          desc.slice(0, 1000),
          body.contact?.slice(0, 120) || null,
          Date.now(),
        ).run();
        return json({ ok: true, reportId: id, status: 'open' }, 201);
      }

      // --- DISABLED LEGACY EMAIL NOTIFICATION ---
      if (pathname.match(/^\/api\/jobs\/[^/]+\/notify-email$/)) {
        return json({ code: 'EMAIL_SERVICE_DISABLED', error: 'Email notifications are disabled.' }, 410);
      }

      // --- 4-CHAIN PRODUCTION MAINNET EVM PAYMENT MODULE (USDT / USDC; GOOGLE REMAINS SOLE LOGIN) ---
      if (pathname.startsWith('/api/payments/')) {
        const paymentMode = await getSetting(env, 'payment_mode', 'mainnet_live');
        if (paymentMode !== 'mainnet_live') {
          return json({ code: 'PAYMENTS_PAUSED', error: 'On-chain payments are temporarily paused for maintenance.' }, 503);
        }

        const territory = getTerritory(req, env);
        if (territory.restricted) {
          return territoryDeniedResponse(territory.reason);
        }

        const current = await getCurrentUser(req, env);
        if (!current) {
          return json({ code: 'AUTH_REQUIRED', error: 'Please sign in with Google before creating or viewing payment orders.' }, 401);
        }
        if (current.user.is_banned === 1) {
          return json({ code: 'ACCOUNT_BANNED', error: 'This account has been suspended.' }, 403);
        }

        const netCfg = await getPaymentNetworksConfig(env.DB, env.PAYMENT_RPC_OVERRIDE_URL);

        const serializeOrder = (o: Record<string, unknown>) => {
          const cid = normalizeChainId(o.chain_id);
          const chainMeta = netCfg.chains[cid];
          return {
            id: o.id,
            orderType: o.order_type,
            planCode: o.plan_code,
            pricingVersion: Number(o.pricing_version || 1),
            creditsToGrant: Number(o.credits_to_grant || 0),
            topupMicroToGrant: Number(o.topup_micro_to_grant || 0),
            topupFormatted: formatMicro(Number(o.topup_micro_to_grant || 0)),
            tokenSymbol: o.token_symbol,
            tokenContract: o.token_contract,
            tokenDecimals: Number(o.token_decimals || 6),
            amountMicro: Number(o.amount_micro || 0),
            amountFormatted: formatMicro(Number(o.amount_micro || 0)),
            amountTokenUnits: String(o.amount_token_units || '0'),
            chainId: cid,
            chainName: chainMeta?.chainName || cid,
            explorerUrl: chainMeta?.explorerUrl || null,
            walletAddress: o.wallet_address || null,
            txHash: o.tx_hash || null,
            blockNumber: o.block_number ? Number(o.block_number) : null,
            confirmations: Number(o.confirmations || 0),
            status: o.status,
            errorCode: o.error_code || null,
            errorMessage: o.error_message || null,
            isTestnet: Boolean(o.is_testnet),
            createdAt: Number(o.created_at || 0),
            expiresAt: Number(o.expires_at || 0),
            verifiedAt: o.verified_at ? Number(o.verified_at) : null,
            fulfilledAt: o.fulfilled_at ? Number(o.fulfilled_at) : null,
          };
        };

        if (method === 'GET' && pathname === '/api/payments/orders') {
          const rows = (
            await env.DB.prepare(
              'SELECT * FROM payment_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 30',
            ).bind(current.user.id).all()
          ).results as Record<string, unknown>[];
          return json({ orders: rows.map(serializeOrder) });
        }

        if (method === 'POST' && pathname === '/api/payments/orders') {
          if (!isSafeRecipientAddress(netCfg.recipientAddress)) {
            return json({ code: 'UNSAFE_RECIPIENT', error: 'Receiving wallet address is not safely configured.' }, 503);
          }

          const body = (await req.json().catch(() => ({}))) as {
            itemCode?: string;
            tokenSymbol?: string;
            chainId?: string | number;
            walletAddress?: string;
          };
          const reqChain = normalizeChainId(body.chainId || '0xa4b1');
          const chainCfg = netCfg.chains[reqChain];
          if (!chainCfg) {
            await logPaymentAnomaly(env.DB, {
              userId: current.user.id,
              chainId: reqChain,
              anomalyType: 'unsupported_chain_attempt',
              expected: { allowedChains: Object.keys(netCfg.chains) },
              actual: { chainId: reqChain },
            });
            return json(
              {
                code: 'UNSUPPORTED_CHAIN',
                error: `Unsupported network (${reqChain}). Supported chains: Arbitrum One, Polygon PoS, Base, BNB Smart Chain.`,
              },
              400,
            );
          }
          const symbol = String(body.tokenSymbol || 'USDC').toUpperCase() as TokenSymbol;
          if (symbol !== 'USDT' && symbol !== 'USDC') {
            return json({ code: 'UNSUPPORTED_TOKEN', error: 'Only whitelisted USDT or USDC tokens are accepted.' }, 400);
          }
          const tokenCfg = chainCfg.tokens[symbol];
          if (!tokenCfg || !isValidEthAddress(tokenCfg.address)) {
            return json({ code: 'TOKEN_NOT_CONFIGURED', error: `${symbol} contract is not configured on ${chainCfg.chainName}.` }, 400);
          }
          const walletAddress = body.walletAddress ? String(body.walletAddress).trim().toLowerCase() : null;
          if (walletAddress && !isValidEthAddress(walletAddress)) {
            return json({ code: 'INVALID_WALLET_ADDRESS', error: 'Invalid wallet address format.' }, 400);
          }

          const idemKey = (req.headers.get('Idempotency-Key') || '').slice(0, 128) || null;
          if (idemKey) {
            const existing = await env.DB.prepare(
              'SELECT * FROM payment_orders WHERE user_id = ? AND idempotency_key = ? LIMIT 1',
            ).bind(current.user.id, idemKey).first<Record<string, unknown>>();
            if (existing) {
              const calldata = encodeErc20Transfer(String(existing.recipient_address), BigInt(String(existing.amount_token_units)));
              return json({
                deduplicated: true,
                order: serializeOrder(existing),
                txRequest: {
                  to: existing.token_contract,
                  data: calldata,
                  value: '0x0',
                  chainId: existing.chain_id,
                },
              });
            }
          }

          const itemCode = String(body.itemCode || '').trim().toLowerCase();
          const limits = await getOperationalLimits(env);
          const pricing = await getCurrentPricing(env.DB);
          const capacity = await computeCapacityState(env.DB, pricing.config, limits.dailyJobLimit);

          let orderType: 'membership' | 'topup' = 'membership';
          let creditsToGrant = 0;
          let topupMicroToGrant = 0;
          let amountMicro = 0;

          if (itemCode === 'plus' || itemCode === 'pro' || itemCode === 'ultra') {
            const av = capacity.plans[itemCode];
            if (!av.available) {
              return json(
                {
                  code: av.reason === 'ultra_quota_reached' ? 'ULTRA_SOLD_OUT' : 'CAPACITY_SOLD_OUT',
                  error: av.reason === 'ultra_quota_reached'
                    ? 'Ultra tier is temporarily sold out for the current cycle.'
                    : 'Current 30-day paid capacity limit reached. Purchases are paused to protect quality.',
                },
                409,
              );
            }
            const plan = pricing.config.plans[itemCode];
            orderType = 'membership';
            creditsToGrant = plan.credits;
            amountMicro = plan.priceMicro;
          } else {
            const pack = pricing.config.topupPacks.find((p) => p.id.toLowerCase() === itemCode);
            if (!pack) {
              return json({ code: 'INVALID_ITEM', error: 'Unknown plan or top-up pack.' }, 400);
            }
            const minSingle = Math.max(10_000, pricing.config.singlePayMicro.standard);
            const equivCredits = Math.ceil(pack.creditMicro / minSingle);
            if (capacity.remainingSellableCredits < equivCredits) {
              return json({ code: 'CAPACITY_SOLD_OUT', error: 'Current 30-day paid capacity limit reached.' }, 409);
            }
            orderType = 'topup';
            topupMicroToGrant = pack.creditMicro;
            amountMicro = pack.priceMicro;
          }

          const amountUnits = microToTokenUnits(amountMicro, tokenCfg.decimals);
          const orderId = `ord_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
          const now = Date.now();
          const expiresAt = now + Math.max(5, netCfg.orderTtlMinutes) * 60 * 1000;

          await env.DB.prepare(
            `INSERT INTO payment_orders (
              id, user_id, idempotency_key, order_type, plan_code, pricing_version,
              credits_to_grant, topup_micro_to_grant, token_symbol, token_contract, token_decimals,
              amount_micro, amount_token_units, chain_id, recipient_address, wallet_address,
              confirmations, status, is_testnet, created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', 0, ?, ?)`,
          ).bind(
            orderId,
            current.user.id,
            idemKey,
            orderType,
            itemCode,
            pricing.version,
            creditsToGrant,
            topupMicroToGrant,
            symbol,
            tokenCfg.address.toLowerCase(),
            tokenCfg.decimals,
            amountMicro,
            amountUnits.toString(),
            chainCfg.chainId,
            netCfg.recipientAddress.toLowerCase(),
            walletAddress,
            now,
            expiresAt,
          ).run();

          const created = (await env.DB.prepare('SELECT * FROM payment_orders WHERE id = ?').bind(orderId).first<Record<string, unknown>>())!;
          invalidatePricingCache();
          const calldata = encodeErc20Transfer(netCfg.recipientAddress, amountUnits);
          return json(
            {
              deduplicated: false,
              order: serializeOrder(created),
              txRequest: {
                to: tokenCfg.address.toLowerCase(),
                data: calldata,
                value: '0x0',
                chainId: chainCfg.chainId,
              },
            },
            201,
          );
        }

        const verifyMatch = pathname.match(/^\/api\/payments\/orders\/(ord_[a-zA-Z0-9_-]+)\/verify$/);
        if (method === 'POST' && verifyMatch) {
          const orderId = verifyMatch[1];
          const order = await env.DB.prepare('SELECT * FROM payment_orders WHERE id = ?').bind(orderId).first<Record<string, unknown>>();
          if (!order) return json({ code: 'NOT_FOUND', error: 'Order not found.' }, 404);
          if (order.user_id !== current.user.id) return json({ code: 'FORBIDDEN', error: 'Forbidden.' }, 403);
          if (order.status === 'fulfilled') {
            const pricing = await getCurrentPricing(env.DB);
            const freshUser = await syncUserEntitlements(env.DB, (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(current.user.id).first<UserRow>())!, pricing.config.freeMonthlyFast);
            return json({ ok: true, alreadyFulfilled: true, order: serializeOrder(order), user: serializeUser(freshUser) });
          }

          const orderChainId = normalizeChainId(order.chain_id);
          const chainCfg = netCfg.chains[orderChainId];
          if (!chainCfg) {
            return json({ code: 'UNSUPPORTED_CHAIN', error: 'Order chain is no longer supported.' }, 400);
          }

          const body = (await req.json().catch(() => ({}))) as { txHash?: string; walletAddress?: string };
          const txHash = String(body.txHash || order.tx_hash || '').trim().toLowerCase();
          if (!isValidTxHash(txHash)) {
            return json({ code: 'INVALID_TX_HASH', error: 'Please supply a valid 0x-prefixed 64-hex-character transaction hash.' }, 400);
          }

          const now = Date.now();
          if (order.status === 'expired' || Number(order.expires_at || 0) <= now) {
            await logPaymentAnomaly(env.DB, {
              orderId,
              userId: current.user.id,
              chainId: orderChainId,
              txHash,
              anomalyType: 'expired_order_payment',
              expected: { expiresAt: order.expires_at },
              actual: { submittedAt: now },
            });
            return json({ code: 'ORDER_EXPIRED', error: 'Order has expired. Contact support with the transaction hash if tokens were sent.' }, 409);
          }

          const dupTx = await env.DB.prepare(
            'SELECT id, user_id FROM payment_orders WHERE chain_id = ? AND tx_hash = ? AND id != ? LIMIT 1',
          ).bind(orderChainId, txHash, orderId).first<{ id: string; user_id: string }>();
          if (dupTx) {
            await logPaymentAnomaly(env.DB, {
              orderId,
              userId: current.user.id,
              chainId: orderChainId,
              txHash,
              anomalyType: 'tx_hash_replay',
              expected: { orderId },
              actual: { existingOrderId: dupTx.id, existingUserId: dupTx.user_id },
            });
            return json({ code: 'TX_ALREADY_USED', error: 'This transaction hash has already been bound to another order.' }, 409);
          }

          const bindWallet = body.walletAddress && isValidEthAddress(body.walletAddress.trim())
            ? body.walletAddress.trim().toLowerCase()
            : (order.wallet_address ? String(order.wallet_address).toLowerCase() : null);

          const verification = await verifyErc20PaymentOnChain(
            chainCfg.rpcUrls,
            {
              chain_id: orderChainId,
              token_contract: String(order.token_contract),
              recipient_address: String(order.recipient_address),
              amount_token_units: String(order.amount_token_units),
              wallet_address: bindWallet,
            },
            txHash,
            chainCfg.minConfirmations,
            orderChainId,
          );

          if (verification.outcome === 'pending' || verification.outcome === 'confirming') {
            await env.DB.prepare(
              `UPDATE payment_orders SET tx_hash = ?, status = 'confirming', confirmations = ?, block_number = COALESCE(?, block_number), error_code = ?, error_message = ? WHERE id = ? AND status IN ('pending','confirming')`,
            ).bind(
              txHash,
              verification.confirmations || 0,
              verification.blockNumber || null,
              verification.code,
              verification.message,
              orderId,
            ).run().catch(() => {});
            const freshOrd = (await env.DB.prepare('SELECT * FROM payment_orders WHERE id = ?').bind(orderId).first<Record<string, unknown>>())!;
            return json({ ok: false, pending: true, code: verification.code, message: verification.message, order: serializeOrder(freshOrd) }, 202);
          }

          if (verification.outcome === 'rejected') {
            if (verification.anomalyType) {
              await logPaymentAnomaly(env.DB, {
                orderId,
                userId: current.user.id,
                chainId: String(order.chain_id),
                txHash,
                anomalyType: verification.anomalyType,
                expected: {
                  chainId: order.chain_id,
                  tokenContract: order.token_contract,
                  recipient: order.recipient_address,
                  amountUnits: order.amount_token_units,
                },
                actual: verification.actual || { code: verification.code, message: verification.message },
              });
            }
            await env.DB.prepare(
              `UPDATE payment_orders SET status = 'rejected', error_code = ?, error_message = ?, block_number = COALESCE(?, block_number), confirmations = COALESCE(?, confirmations) WHERE id = ? AND status IN ('pending','confirming')`,
            ).bind(verification.code, verification.message, verification.blockNumber || null, verification.confirmations || 0, orderId).run();
            const freshOrd = (await env.DB.prepare('SELECT * FROM payment_orders WHERE id = ?').bind(orderId).first<Record<string, unknown>>())!;
            return json({ ok: false, code: verification.code, error: verification.message, order: serializeOrder(freshOrd) }, 422);
          }

          // Atomic fulfillment — prevents concurrent double-credit on same order
          let fulfillRes;
          try {
            fulfillRes = await env.DB.prepare(
              `UPDATE payment_orders
               SET status = 'fulfilled',
                   tx_hash = ?,
                   wallet_address = COALESCE(wallet_address, ?),
                   block_number = ?,
                   confirmations = ?,
                   error_code = NULL,
                   error_message = NULL,
                   verified_at = ?,
                   fulfilled_at = ?
               WHERE id = ? AND status IN ('pending','confirming')`,
            ).bind(
              txHash,
              verification.fromAddress || bindWallet,
              verification.blockNumber || 0,
              verification.confirmations || 1,
              now,
              now,
              orderId,
            ).run();
          } catch {
            await logPaymentAnomaly(env.DB, {
              orderId,
              userId: current.user.id,
              chainId: String(order.chain_id),
              txHash,
              anomalyType: 'tx_hash_replay_constraint',
              expected: { orderId },
              actual: { txHash },
            });
            return json({ code: 'TX_ALREADY_USED', error: 'This transaction hash has already been used.' }, 409);
          }

          if (fulfillRes.meta.changes === 1) {
            if (order.order_type === 'membership') {
              const durationMs = 30 * 86400 * 1000;
              const creditsGranted = Number(order.credits_to_grant || 0);
              const expAt = now + durationMs;
              const memId = `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

              await env.DB.prepare(
                `UPDATE user_memberships SET status = 'superseded', superseded_at = ? WHERE user_id = ? AND status = 'active'`,
              ).bind(now, current.user.id).run();
              await env.DB.prepare(
                `INSERT INTO user_memberships (id, user_id, order_id, plan_code, pricing_version, credits_granted, credits_remaining, price_micro, token_symbol, starts_at, expires_at, status, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
              ).bind(
                memId,
                current.user.id,
                orderId,
                order.plan_code,
                Number(order.pricing_version || 1),
                creditsGranted,
                creditsGranted,
                Number(order.amount_micro || 0),
                String(order.token_symbol),
                now,
                expAt,
                now,
              ).run();
              await env.DB.prepare(
                `UPDATE users
                 SET membership_tier = ?,
                     membership_credits_limit = ?,
                     membership_credits_remaining = ?,
                     membership_credits_reserved = 0,
                     membership_expires_at = ?,
                     membership_pricing_version = ?,
                     updated_at = ?
                 WHERE id = ?`,
              ).bind(
                String(order.plan_code),
                creditsGranted,
                creditsGranted,
                expAt,
                Number(order.pricing_version || 1),
                now,
                current.user.id,
              ).run();
            } else {
              const addMicro = Number(order.topup_micro_to_grant || 0);
              await env.DB.prepare(
                `UPDATE users SET topup_balance_micro = topup_balance_micro + ?, updated_at = ? WHERE id = ?`,
              ).bind(addMicro, now, current.user.id).run();
            }
          }

          const fulfilledOrder = (await env.DB.prepare('SELECT * FROM payment_orders WHERE id = ?').bind(orderId).first<Record<string, unknown>>())!;
          invalidatePricingCache();
          const freshUser = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(current.user.id).first<UserRow>())!;
          return json({
            ok: true,
            order: serializeOrder(fulfilledOrder),
            user: serializeUser(freshUser),
          });
        }

        return json({ code: 'NOT_FOUND', error: 'Payment endpoint not found.' }, 404);
      }

      // --- CREATE JOB (REQUIRES GOOGLE USER AUTH) ---
      if (method === 'POST' && pathname === '/api/jobs') {
        await sweepTimedOutJobs(env).catch(() => {});
        const territory = getTerritory(req, env);
        if (territory.restricted) {
          return territoryDeniedResponse(territory.reason);
        }
        const current = await getCurrentUser(req, env);
        if (!current) {
          return json({ code: 'AUTH_REQUIRED', error: 'Please sign in with Google to generate 3D models.' }, 401);
        }
        if (current.user.is_banned === 1) {
          return json({ code: 'ACCOUNT_BANNED', error: 'This account has been suspended.' }, 403);
        }
        if (!(await getIntakeEnabled(env))) {
          return json({ code: 'INTAKE_CLOSED', error: 'Generation intake is temporarily paused. No quota was deducted.' }, 503);
        }

        const limits = await getOperationalLimits(env);
        const pricing = await getCurrentPricing(env.DB);
        const syncedUser = await syncUserEntitlements(env.DB, current.user, pricing.config.freeMonthlyFast);
        const form = await req.formData();
        const file = form.get('image') as File | null;
        if (!file || typeof file === 'string') {
          return json({ code: 'MISSING_IMAGE', error: 'Please upload a valid PNG, JPEG, or WebP image.' }, 400);
        }

        const rawTier = String(form.get('qualityTier') || 'fast').toLowerCase();
        const qualityTier: QualityTierId = rawTier === 'standard' || rawTier === 'high' ? rawTier : 'fast';
        const presets = await getQualityPresets(env);
        if (!presets[qualityTier]?.enabled) {
          return json({ code: 'TIER_NOT_AVAILABLE', error: `The ${presets[qualityTier]?.labelEn || qualityTier} tier is not yet open.` }, 403);
        }

        // Idempotency check BEFORE concurrency/rate limit so accidental double-clicks return existing job
        const idemKey = (req.headers.get('Idempotency-Key') || '').slice(0, 128) || null;
        if (idemKey) {
          const dup = await env.DB.prepare(
            'SELECT * FROM jobs WHERE user_id = ? AND idempotency_key = ? ORDER BY created_at DESC LIMIT 1',
          ).bind(syncedUser.id, idemKey).first();
          if (dup) {
            return json({
              deduplicated: true,
              job: serializeJob(dup),
              user: serializeUser(syncedUser),
            });
          }
        }

        const activeRow = await env.DB.prepare(
          `SELECT COUNT(*) AS cnt FROM jobs WHERE user_id = ? AND status IN ('queued','processing')`,
        ).bind(syncedUser.id).first<{ cnt: number }>();
        if (Number(activeRow?.cnt || 0) >= 1) {
          return json({ code: 'USER_JOB_ACTIVE', error: 'You already have an active generation in progress.' }, 429);
        }

        const ipHash = await computeIpHash(req, env);
        const ipAllowed = await checkAndLogIpLimit(env, ipHash, 'job_submit', 12, 3600 * 1000);
        if (!ipAllowed) {
          return json({ code: 'IP_RATE_LIMITED', error: 'Too many submissions from this network in the last hour.' }, 429);
        }

        // Fast pre-check before moderation (atomic reservation happens after moderation & storage upload)
        const nowCheck = Date.now();
        const tierCost = pricing.config.tierCredits[qualityTier];
        const hasMemCredits =
          Boolean(syncedUser.membership_tier && syncedUser.membership_tier !== 'free') &&
          Number(syncedUser.membership_expires_at || 0) > nowCheck &&
          Number(syncedUser.membership_credits_remaining || 0) >= tierCost;
        const hasFreeFast = qualityTier === 'fast' && Number(syncedUser.free_remaining || 0) >= 1;
        const singleMicroNeeded = qualityTier === 'high' ? pricing.config.singlePayMicro.high : pricing.config.singlePayMicro.standard;
        const hasTopup = qualityTier !== 'fast' && Number(syncedUser.topup_balance_micro || 0) >= singleMicroNeeded;
        if (!hasMemCredits && !hasFreeFast && !hasTopup) {
          if (qualityTier === 'fast') {
            return json({ code: 'QUOTA_EXHAUSTED', error: `You have used all ${syncedUser.free_limit} free Fast generations this UTC month.` }, 403);
          }
          return json(
            {
              code: 'PAID_TIER_REQUIRED',
              error: `${qualityTier === 'high' ? 'High-Def' : 'Standard'} requires an active membership or ${formatMicro(singleMicroNeeded)} USDT/USDC top-up balance.`,
            },
            403,
          );
        }

        // Check global queue cap & daily cap
        const qRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('queued','processing')`).first<{ cnt: number }>();
        if (Number(qRow?.cnt || 0) >= limits.maxQueueDepth) {
          return json({ code: 'QUEUE_FULL', error: `Queue is full (${limits.maxQueueDepth} active jobs). Please try again shortly.` }, 503);
        }
        const todayStart = startOfUtcDayMs();
        const todayRow = await env.DB.prepare(
          `SELECT COUNT(*) AS cnt FROM jobs WHERE created_at >= ? AND status NOT IN ('failed','cancelled','timed_out')`,
        ).bind(todayStart).first<{ cnt: number }>();
        if (Number(todayRow?.cnt || 0) >= limits.dailyJobLimit) {
          return json({ code: 'DAILY_LIMIT_REACHED', error: 'Daily generation capacity reached. Please try again tomorrow.' }, 503);
        }

        const rawBuf = await file.arrayBuffer();
        const rawBytes = new Uint8Array(rawBuf);
        const val = validateImageBytes(rawBytes, maxUploadBytes, maxImageDim);
        if (!val.ok) {
          await logModEvent(env, { sessionId: current.user.id, stage: 'input', decision: 'reject', category: 'invalid_file', reasonCode: val.code });
          return json({ code: val.code, error: val.error, canRetry: true }, 400);
        }

        // Recent duplicate image hash check within 120s
        const sha = await sha256Hex(rawBytes);
        const now = Date.now();
        const dupSha = await env.DB.prepare(
          `SELECT * FROM jobs WHERE user_id = ? AND input_sha256 = ? AND created_at >= ? AND status IN ('queued','processing','succeeded') ORDER BY created_at DESC LIMIT 1`,
        ).bind(current.user.id, sha, now - 120_000).first();
        if (dupSha) {
          return json({
            deduplicated: true,
            job: serializeJob(dupSha),
            user: serializeUser(current.user),
          });
        }

        // PRE-QUEUE synchronous fail-closed moderation
        let modResp: Response;
        try {
          modResp = await relayFetch(env, '/moderate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream', 'X-Moderation-Stage': 'input', 'X-Policy-Region': env.POLICY_REGION || 'sg_strict' },
            body: rawBuf,
          });
        } catch {
          await logModEvent(env, { sessionId: current.user.id, stage: 'input', decision: 'error', category: 'service', reasonCode: 'MODERATION_UNAVAILABLE' });
          return json({ code: 'MODERATION_UNAVAILABLE', error: 'Content safety service unavailable. No quota was deducted.', canRetry: true }, 503);
        }
        const modData = (await modResp.json().catch(() => null)) as { decision?: string; category?: string; reasonCode?: string; message?: string } | null;
        if (!modData || modData.decision !== 'allow' || !modResp.ok) {
          const isReject = modData?.decision === 'reject';
          await logModEvent(env, {
            sessionId: current.user.id,
            stage: 'input',
            decision: isReject ? 'reject' : 'error',
            category: modData?.category || (isReject ? 'policy' : 'service'),
            reasonCode: modData?.reasonCode || (isReject ? 'CONTENT_POLICY_REJECTED' : 'MODERATION_UNAVAILABLE'),
          });
          return json(
            {
              code: modData?.reasonCode || (isReject ? 'CONTENT_POLICY_REJECTED' : 'MODERATION_UNAVAILABLE'),
              category: modData?.category || null,
              error: modData?.message || (isReject ? 'Image rejected by safety policy. No quota was deducted.' : 'Content safety service unavailable. No quota was deducted.'),
              canRetry: true,
            },
            isReject ? 422 : 503,
          );
        }
        await logModEvent(env, { sessionId: current.user.id, stage: 'input', decision: 'allow', reasonCode: 'ALLOWED' });

        const removeBg = form.get('removeBg') === null ? 1 : String(form.get('removeBg')) !== 'false' ? 1 : 0;
        const jobId = `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
        const ttlHours = Number(env.JOB_TTL_HOURS || 24);

        // Upload private input BEFORE reserving quota or inserting queued job
        const putRes = await relayFetch(env, `/objects/jobs/${jobId}/input.${val.ext}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: rawBuf,
        });
        if (!putRes.ok) {
          return json({ code: 'STORAGE_ERROR', error: 'Private storage unavailable. No quota was deducted.' }, 503);
        }

        // Atomic quota reservation (membership -> free fast -> top-up balance)
        const reservation = await reserveJobQuota(env.DB, syncedUser, qualityTier, pricing, now);
        if (!reservation.ok) {
          await relayFetch(env, `/objects/jobs/${jobId}/input.${val.ext}`, { method: 'DELETE' }).catch(() => {});
          return json({ code: reservation.code, error: reservation.error }, 403);
        }

        try {
          // Ensure FK compatibility with legacy jobs.session_id -> sessions(id) while keeping V3/V4 schema intact
          await env.DB.prepare(
            `INSERT OR IGNORE INTO sessions (id, recovery_code, free_remaining, free_reserved, paid_credits, paid_reserved, created_at, updated_at)
             VALUES (?, ?, 0, 0, 0, 0, ?, ?)`,
          ).bind(syncedUser.id, `G-${syncedUser.id.slice(4, 16).toUpperCase()}`, now, now).run();
          await env.DB.prepare(
            `INSERT INTO jobs (id, session_id, user_id, is_internal, idempotency_key, input_sha256, input_ext, input_size, remove_bg, status, quota_source, credit_cost, amount_micro_cost, pricing_version, entitlement, quality_tier, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, 'unlocked', ?, ?, ?)`,
          ).bind(
            jobId,
            syncedUser.id,
            syncedUser.id,
            syncedUser.is_internal ? 1 : 0,
            idemKey,
            sha,
            val.ext,
            rawBytes.length,
            removeBg,
            reservation.quotaSource,
            reservation.creditCost,
            reservation.amountMicroCost,
            reservation.pricingVersion,
            qualityTier,
            now,
            now + ttlHours * 3600_000,
          ).run();
        } catch (dbErr) {
          await relayFetch(env, `/objects/jobs/${jobId}/input.${val.ext}`, { method: 'DELETE' }).catch(() => {});
          await refundJobQuota(env.DB, {
            id: '',
            user_id: syncedUser.id,
            quota_source: reservation.quotaSource,
            credit_cost: reservation.creditCost,
            amount_micro_cost: reservation.amountMicroCost,
          }, Date.now()).catch(() => {});
          throw dbErr;
        }

        const job = (await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(jobId).first())!;
        const freshUser = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(current.user.id).first<UserRow>())!;
        const qPos = Number((await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status='queued' AND created_at <= ?`).bind(job.created_at).first<{ cnt: number }>())?.cnt || 1);
        const wRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM workers WHERE last_heartbeat_at > ?').bind(Date.now() - 25000).first<{ cnt: number }>();

        return json(
          {
            deduplicated: false,
            workerOnline: Number(wRow?.cnt || 0) > 0,
            job: serializeJob(job, qPos),
            user: serializeUser(freshUser),
          },
          201,
        );
      }

      // --- PERSONAL JOB HISTORY LIST (ACCOUNT-SCOPED) ---
      if (method === 'GET' && pathname === '/api/jobs') {
        const current = await getCurrentUser(req, env);
        if (!current) return json({ code: 'AUTH_REQUIRED', error: 'Sign-in required.' }, 401);
        const rows = (
          await env.DB.prepare('SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 100')
            .bind(current.user.id)
            .all()
        ).results as Record<string, unknown>[];
        return json({ jobs: (rows || []).map((j) => serializeJob(j)) });
      }

      // --- JOB STATUS / CANCEL / INPUT-THUMB / PREVIEW / FULL-VIEW / SIGNED DOWNLOAD ---
      const jobMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)$/);
      if (method === 'GET' && jobMatch) {
        const current = await getCurrentUser(req, env);
        if (!current) return json({ code: 'AUTH_REQUIRED', error: 'Sign-in required.' }, 401);
        const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(jobMatch[1]).first();
        if (!job) return json({ code: 'NOT_FOUND', error: 'Job not found.' }, 404);
        if (job.user_id !== current.user.id) return json({ code: 'FORBIDDEN', error: 'Forbidden.' }, 403);
        const qPos = job.status === 'queued'
          ? Number((await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status='queued' AND created_at <= ?`).bind(job.created_at).first<{ cnt: number }>())?.cnt || 1)
          : 0;
        const wRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM workers WHERE last_heartbeat_at > ?').bind(Date.now() - 25000).first<{ cnt: number }>();
        return json({ workerOnline: Number(wRow?.cnt || 0) > 0, job: serializeJob(job, qPos) });
      }

      const cancelMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        const current = await getCurrentUser(req, env);
        if (!current) return json({ code: 'AUTH_REQUIRED', error: 'Sign-in required.' }, 401);
        const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(cancelMatch[1]).first();
        if (!job) return json({ code: 'NOT_FOUND', error: 'Job not found.' }, 404);
        if (job.user_id !== current.user.id) return json({ code: 'FORBIDDEN', error: 'Forbidden.' }, 403);
        let refunded = false;
        if (job.status === 'queued' || job.status === 'processing') {
          const upd = await env.DB.prepare(
            `UPDATE jobs SET status='cancelled', error_code='USER_CANCELLED', error_message='Cancelled by user. Quota refunded.', completed_at=? WHERE id=? AND status IN ('queued','processing')`,
          ).bind(Date.now(), job.id).run();
          if (upd.meta.changes === 1) {
            await refundQuota(env, job);
            refunded = true;
          }
        }
        const updJob = (await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(job.id).first())!;
        const freshUser = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(current.user.id).first<UserRow>())!;
        return json({ cancelled: true, refunded, job: serializeJob(updJob), user: serializeUser(freshUser) });
      }

      const inputThumbMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)\/input-thumb$/);
      if (method === 'GET' && inputThumbMatch) {
        const territory = getTerritory(req, env);
        if (territory.restricted) return territoryDeniedResponse(territory.reason);
        const current = await getCurrentUser(req, env);
        if (!current) return json({ code: 'AUTH_REQUIRED', error: 'Sign-in required.' }, 401);
        const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(inputThumbMatch[1]).first();
        if (!job) return json({ code: 'NOT_FOUND', error: 'Not found.' }, 404);
        if (job.user_id !== current.user.id) return json({ code: 'FORBIDDEN', error: 'Forbidden.' }, 403);
        if (job.takedown_at) return json({ code: 'ASSET_REMOVED', error: 'This asset has been removed.' }, 410);
        if (job.expires_at && Number(job.expires_at) <= Date.now()) {
          return json({ code: 'ASSET_EXPIRED', error: 'Reference image expired.' }, 404);
        }
        const ext = String(job.input_ext || 'png').toLowerCase();
        const obj = await relayFetch(env, `/objects/jobs/${job.id}/input.${ext}`);
        if (!obj.ok) return json({ code: 'ASSET_EXPIRED', error: 'Reference image unavailable or expired.' }, 404);
        const contentType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
        return new Response(obj.body, {
          headers: {
            'Content-Type': contentType,
            'Cache-Control': 'private, max-age=3600',
            'Vary': 'X-Real-Client-Country, CF-IPCountry',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      const prevMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)\/preview$/);
      if (method === 'GET' && prevMatch) {
        const territory = getTerritory(req, env);
        if (territory.restricted) return territoryDeniedResponse(territory.reason);
        const current = await getCurrentUser(req, env);
        if (!current) return json({ code: 'AUTH_REQUIRED', error: 'Sign-in required.' }, 401);
        const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(prevMatch[1]).first();
        if (!job) return json({ code: 'NOT_FOUND', error: 'Not found.' }, 404);
        if (job.user_id !== current.user.id) return json({ code: 'FORBIDDEN', error: 'Forbidden.' }, 403);
        if (job.takedown_at) return json({ code: 'ASSET_REMOVED', error: 'This asset has been removed.' }, 410);
        const obj = await relayFetch(env, `/objects/jobs/${job.id}/preview.glb`);
        if (!obj.ok) return json({ code: 'PREVIEW_EXPIRED', error: 'Preview unavailable or expired.' }, 404);
        return new Response(obj.body, { headers: { 'Content-Type': 'model/gltf-binary', 'Cache-Control': 'private, no-store', 'Vary': 'X-Real-Client-Country, CF-IPCountry' } });
      }

      const fullViewMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)\/full-view$/);
      if (method === 'GET' && fullViewMatch) {
        const territory = getTerritory(req, env);
        if (territory.restricted) return territoryDeniedResponse(territory.reason);
        const current = await getCurrentUser(req, env);
        if (!current) return json({ code: 'AUTH_REQUIRED', error: 'Sign-in required.' }, 401);
        const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(fullViewMatch[1]).first();
        if (!job) return json({ code: 'NOT_FOUND', error: 'Not found.' }, 404);
        if (job.user_id !== current.user.id) return json({ code: 'FORBIDDEN', error: 'Forbidden.' }, 403);
        if (job.takedown_at) return json({ code: 'ASSET_REMOVED', error: 'This asset has been removed.' }, 410);
        const obj = await relayFetch(env, `/objects/jobs/${job.id}/full.glb`);
        if (!obj.ok) return json({ code: 'ASSET_EXPIRED', error: 'Asset expired.' }, 404);
        return new Response(obj.body, { headers: { 'Content-Type': 'model/gltf-binary', 'Cache-Control': 'private, no-store', 'Vary': 'X-Real-Client-Country, CF-IPCountry' } });
      }

      const dlTokMatch = pathname.match(/^\/api\/jobs\/(job_[a-zA-Z0-9_-]+)\/download-token$/);
      if (method === 'POST' && dlTokMatch) {
        const territory = getTerritory(req, env);
        if (territory.restricted) return territoryDeniedResponse(territory.reason);
        const current = await getCurrentUser(req, env);
        if (!current) return json({ code: 'AUTH_REQUIRED', error: 'Sign-in required.' }, 401);
        const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(dlTokMatch[1]).first();
        if (!job) return json({ code: 'NOT_FOUND', error: 'Not found.' }, 404);
        if (job.user_id !== current.user.id) return json({ code: 'FORBIDDEN', error: 'Forbidden.' }, 403);
        if (job.takedown_at) return json({ code: 'ASSET_REMOVED', error: 'This asset has been removed.' }, 410);
        if (job.status !== 'succeeded') return json({ code: 'JOB_NOT_READY', error: 'Not ready.' }, 409);
        const exp = Date.now() + dlTtlSec * 1000;
        const token = await signToken({ jobId: job.id, userId: current.user.id, asset: 'full', exp }, env.DOWNLOAD_TOKEN_SECRET);
        return json({ token, url: `/api/downloads/${encodeURIComponent(token)}`, expiresAt: exp, ttlSeconds: dlTtlSec });
      }

      const dlMatch = pathname.match(/^\/api\/downloads\/(.+)$/);
      if (method === 'GET' && dlMatch) {
        const territory = getTerritory(req, env);
        if (territory.restricted) return territoryDeniedResponse(territory.reason);
        const payload = await verifyToken(decodeURIComponent(dlMatch[1]), env.DOWNLOAD_TOKEN_SECRET);
        if (!payload || payload.asset !== 'full' || !payload.jobId || !payload.userId) {
          return json({ code: 'INVALID_OR_EXPIRED_TOKEN', error: 'Download link expired or invalid.' }, 401);
        }
        const current = await getCurrentUser(req, env);
        if (!current || current.user.id !== payload.userId) {
          return json({ code: 'USER_MISMATCH', error: 'Download link is bound to another account.' }, 403);
        }
        const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(payload.jobId).first();
        if (!job) return json({ code: 'NOT_FOUND', error: 'Not found.' }, 404);
        if (job.takedown_at) return json({ code: 'ASSET_REMOVED', error: 'This asset has been removed.' }, 410);
        const obj = await relayFetch(env, `/objects/jobs/${job.id}/full.glb`);
        if (!obj.ok) return json({ code: 'ASSET_EXPIRED', error: 'File expired or removed.' }, 404);
        const dlId = `dl_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        await env.DB.prepare(
          `INSERT INTO download_events (id, job_id, session_id, asset_type, created_at) VALUES (?, ?, ?, 'full_pbr', ?)`,
        ).bind(dlId, job.id, current.user.id, Date.now()).run().catch(() => {});
        return new Response(obj.body, {
          headers: {
            'Content-Type': 'model/gltf-binary',
            'Content-Disposition': `attachment; filename="meshforge-${String(job.id).slice(4, 12)}-pbr.glb"`,
            'Cache-Control': 'private, no-store',
          },
        });
      }

      // --- LEAST-PRIVILEGE SUPERVISOR CONTROL HEARTBEAT ---
      if (method === 'POST' && pathname === '/api/worker/control/heartbeat') {
        const expectedCtrl = env.WORKER_CONTROL_SECRET || env.WORKER_SECRET;
        if (!isBearerMatch(req, expectedCtrl)) {
          return json({ code: 'CONTROL_UNAUTHORIZED', error: 'Unauthorized' }, 401);
        }
        const body = (await req.json().catch(() => ({}))) as {
          workerId?: string;
          supervisorState?: string;
          workerPid?: number | null;
          lastError?: string | null;
          gpuStats?: Record<string, unknown> | null;
        };
        const workerId = String(body.workerId || 'gpu-170hx-01').slice(0, 64);
        const supervisorState = ['running', 'draining', 'stopped'].includes(String(body.supervisorState || ''))
          ? String(body.supervisorState)
          : 'stopped';
        const workerPid = typeof body.workerPid === 'number' && Number.isFinite(body.workerPid) ? Math.floor(body.workerPid) : null;
        const lastError = body.lastError ? String(body.lastError).slice(0, 160) : null;
        const gpuStatsJson = body.gpuStats && typeof body.gpuStats === 'object' ? JSON.stringify(body.gpuStats) : null;
        const now = Date.now();
        await env.DB.prepare(
          `INSERT INTO workers (id, model_adapter, status, last_heartbeat_at, jobs_completed, jobs_failed, supervisor_heartbeat_at, supervisor_state, worker_pid, last_error, gpu_stats_json)
           VALUES (?, 'hunyuan_gradio', 'offline', 0, 0, 0, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             supervisor_heartbeat_at = excluded.supervisor_heartbeat_at,
             supervisor_state = excluded.supervisor_state,
             worker_pid = excluded.worker_pid,
             last_error = excluded.last_error,
             gpu_stats_json = COALESCE(excluded.gpu_stats_json, workers.gpu_stats_json)`,
        ).bind(workerId, now, supervisorState, workerPid, lastError, gpuStatsJson).run();

        const desiredState = await getWorkerDesiredState(env);
        return json({ ok: true, desiredState, pollIntervalMs: 5000 });
      }

      // --- GPU WORKER OUTBOUND API ---
      if (pathname.startsWith('/api/worker/')) {
        if (!isBearerMatch(req, env.WORKER_SECRET)) {
          return json({ code: 'WORKER_UNAUTHORIZED', error: 'Unauthorized' }, 401);
        }

        if (method === 'POST' && pathname === '/api/worker/claim') {
          await sweepTimedOutJobs(env).catch(() => {});
          const desiredState = await getWorkerDesiredState(env);
          const body = (await req.json().catch(() => ({}))) as {
            workerId?: string;
            modelAdapter?: string;
            gpuStats?: Record<string, unknown> | null;
            pid?: number | null;
            skipClaim?: boolean;
            status?: string;
          };
          const workerId = String(body.workerId || 'gpu-worker-01').slice(0, 64);
          const modelAdapter = String(body.modelAdapter || 'hunyuan_gradio').slice(0, 64);
          const reportedStatus = ['idle', 'busy', 'yielding_gpu', 'draining'].includes(String(body.status || ''))
            ? String(body.status)
            : body.skipClaim
              ? 'yielding_gpu'
              : 'idle';
          const gpuStatsJson = body.gpuStats && typeof body.gpuStats === 'object' ? JSON.stringify(body.gpuStats) : null;
          const workerPid = typeof body.pid === 'number' && Number.isFinite(body.pid) ? Math.floor(body.pid) : null;
          const now = Date.now();
          await env.DB.prepare(
            `INSERT INTO workers (id, model_adapter, status, last_heartbeat_at, jobs_completed, jobs_failed, gpu_stats_json, worker_pid)
             VALUES (?, ?, ?, ?, 0, 0, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               model_adapter = excluded.model_adapter,
               status = excluded.status,
               last_heartbeat_at = excluded.last_heartbeat_at,
               gpu_stats_json = COALESCE(excluded.gpu_stats_json, workers.gpu_stats_json),
               worker_pid = COALESCE(excluded.worker_pid, workers.worker_pid)`,
          ).bind(workerId, modelAdapter, reportedStatus, now, gpuStatsJson, workerPid).run();

          const qRemRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('queued','processing')`).first<{ cnt: number }>();
          const queueRemaining = Number(qRemRow?.cnt || 0);

          if (body.skipClaim || desiredState === 'stopped') {
            return json({ job: null, queueRemaining, desiredState });
          }

          const job = await env.DB.prepare(`SELECT * FROM jobs WHERE status='queued' ORDER BY created_at ASC LIMIT 1`).first();
          if (!job) return json({ job: null, queueRemaining: 0, desiredState });
          const upd = await env.DB.prepare(
            `UPDATE jobs SET status='processing', worker_id=?, model_adapter=?, claimed_at=?, heartbeat_at=? WHERE id=? AND status='queued'`,
          ).bind(workerId, modelAdapter, now, now, job.id).run();
          if (!upd.meta.changes) return json({ job: null, queueRemaining, desiredState });
          await env.DB.prepare(`UPDATE workers SET status='busy', last_heartbeat_at=? WHERE id=?`).bind(now, workerId).run();

          const presets = await getQualityPresets(env);
          const tierId = (job.quality_tier === 'standard' || job.quality_tier === 'high' ? job.quality_tier : 'fast') as QualityTierId;
          const qp = presets[tierId];
          return json({
            queueRemaining,
            desiredState,
            job: {
              id: job.id,
              inputExt: job.input_ext,
              inputSize: job.input_size,
              removeBg: Boolean(job.remove_bg),
              qualityTier: tierId,
              qualityParams: {
                steps: qp.steps,
                octreeResolution: qp.octreeResolution,
                numChunks: qp.numChunks,
                guidanceScale: qp.guidanceScale,
                targetFaceNum: qp.targetFaceNum,
                maxNumView: qp.maxNumView,
                mvResolution: qp.mvResolution,
                textureSize: qp.textureSize,
                jpegQuality: qp.jpegQuality,
              },
              createdAt: job.created_at,
            },
          });
        }

        const wInput = pathname.match(/^\/api\/worker\/jobs\/(job_[a-zA-Z0-9_-]+)\/input$/);
        if (method === 'GET' && wInput) {
          const job = await env.DB.prepare('SELECT input_ext FROM jobs WHERE id = ?').bind(wInput[1]).first<{ input_ext: string }>();
          if (!job) return json({ error: 'Not found' }, 404);
          const obj = await relayFetch(env, `/objects/jobs/${wInput[1]}/input.${job.input_ext}`);
          if (!obj.ok) return json({ error: 'Input missing' }, 404);
          return new Response(obj.body, { headers: { 'Cache-Control': 'no-store' } });
        }

        const wHb = pathname.match(/^\/api\/worker\/jobs\/(job_[a-zA-Z0-9_-]+)\/heartbeat$/);
        if (method === 'POST' && wHb) {
          const body = (await req.json().catch(() => ({}))) as { workerId?: string; gpuStats?: Record<string, unknown> | null; pid?: number | null; status?: string };
          const now = Date.now();
          const desiredState = await getWorkerDesiredState(env);
          const job = await env.DB.prepare('SELECT status FROM jobs WHERE id = ?').bind(wHb[1]).first<{ status: string }>();
          if (!job) return json({ exists: false, cancelled: true, desiredState });
          if (body.workerId) {
            const gpuStatsJson = body.gpuStats && typeof body.gpuStats === 'object' ? JSON.stringify(body.gpuStats) : null;
            const workerPid = typeof body.pid === 'number' && Number.isFinite(body.pid) ? Math.floor(body.pid) : null;
            await env.DB.prepare(
              `UPDATE workers SET last_heartbeat_at=?, status=?, gpu_stats_json=COALESCE(?, gpu_stats_json), worker_pid=COALESCE(?, worker_pid) WHERE id=?`,
            ).bind(now, body.status === 'draining' ? 'draining' : 'busy', gpuStatsJson, workerPid, body.workerId).run();
          }
          if (job.status === 'cancelled' || job.status === 'timed_out') return json({ exists: true, cancelled: true, desiredState });
          await env.DB.prepare('UPDATE jobs SET heartbeat_at=? WHERE id=?').bind(now, wHb[1]).run();
          return json({ exists: true, cancelled: false, status: job.status, desiredState });
        }

        // Memory-safe streaming artifact upload directly to Singapore relay
        const wArt = pathname.match(/^\/api\/worker\/jobs\/(job_[a-zA-Z0-9_-]+)\/artifact$/);
        if (method === 'PUT' && wArt) {
          const kind = url.searchParams.get('kind');
          if (kind !== 'preview' && kind !== 'full') {
            return json({ error: 'Invalid artifact kind' }, 400);
          }
          const job = await env.DB.prepare('SELECT status FROM jobs WHERE id = ?').bind(wArt[1]).first<{ status: string }>();
          if (!job) return json({ error: 'Not found' }, 404);
          if (job.status === 'cancelled' || job.status === 'timed_out') return json({ code: 'JOB_ABORTED' }, 409);
          const putRes = await relayFetch(env, `/objects/jobs/${wArt[1]}/${kind}.glb`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'model/gltf-binary',
              ...(req.headers.get('Content-Length') ? { 'Content-Length': req.headers.get('Content-Length')! } : {}),
            },
            body: req.body,
            // @ts-expect-error required for streaming ReadableStream bodies in fetch
            duplex: 'half',
          });
          if (!putRes.ok) {
            return json({ error: 'Relay artifact upload failed' }, 502);
          }
          return json({ ok: true, kind });
        }

        const wComplete = pathname.match(/^\/api\/worker\/jobs\/(job_[a-zA-Z0-9_-]+)\/complete$/);
        if (method === 'POST' && wComplete) {
          const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(wComplete[1]).first();
          if (!job) return json({ error: 'Not found' }, 404);
          if (job.status === 'cancelled' || job.status === 'timed_out') return json({ code: 'JOB_ABORTED' }, 409);

          const ct = req.headers.get('Content-Type') || '';
          let workerId = String(job.worker_id || 'gpu-170hx-01');
          let modelAdapter = 'hunyuan_gradio';
          let prevSize = 0;
          let fullSize = 0;
          let meshStatsJson: string | null = null;

          if (ct.includes('application/json')) {
            const body = (await req.json().catch(() => ({}))) as {
              workerId?: string;
              modelAdapter?: string;
              previewSize?: number;
              fullSize?: number;
              meshStats?: Record<string, unknown> | null;
            };
            workerId = String(body.workerId || workerId);
            modelAdapter = String(body.modelAdapter || modelAdapter);
            prevSize = Number(body.previewSize || 0);
            fullSize = Number(body.fullSize || 0);
            if (body.meshStats && typeof body.meshStats === 'object') {
              meshStatsJson = JSON.stringify(body.meshStats);
            }
          } else {
            const form = await req.formData();
            const prev = form.get('previewGlb') as File | null;
            const full = form.get('fullGlb') as File | null;
            if (!prev || !full) return json({ error: 'Missing GLBs' }, 400);
            const prevBuf = await prev.arrayBuffer();
            const fullBuf = await full.arrayBuffer();
            await relayFetch(env, `/objects/jobs/${job.id}/preview.glb`, { method: 'PUT', body: prevBuf });
            await relayFetch(env, `/objects/jobs/${job.id}/full.glb`, { method: 'PUT', body: fullBuf });
            prevSize = prevBuf.byteLength;
            fullSize = fullBuf.byteLength;
            workerId = String(form.get('workerId') || workerId);
            modelAdapter = String(form.get('modelAdapter') || modelAdapter);
            const msRaw = form.get('meshStatsJson');
            if (typeof msRaw === 'string' && msRaw) meshStatsJson = msRaw;
          }

          const now = Date.now();
          await env.DB.prepare(
            `UPDATE jobs SET status='succeeded', worker_id=?, model_adapter=?, preview_size=?, full_size=?, mesh_stats_json=COALESCE(?, mesh_stats_json), heartbeat_at=?, completed_at=? WHERE id=?`,
          ).bind(workerId, modelAdapter, prevSize, fullSize, meshStatsJson, now, now, job.id).run();
          await commitQuota(env, job);
          await env.DB.prepare(`UPDATE workers SET status='idle', jobs_completed=jobs_completed+1, last_heartbeat_at=? WHERE id=?`)
            .bind(now, workerId).run();
          return json({ ok: true, jobId: job.id });
        }

        const wFail = pathname.match(/^\/api\/worker\/jobs\/(job_[a-zA-Z0-9_-]+)\/fail$/);
        if (method === 'POST' && wFail) {
          const body = (await req.json().catch(() => ({}))) as { workerId?: string; errorCode?: string; errorMessage?: string };
          const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(wFail[1]).first();
          if (!job) return json({ error: 'Not found' }, 404);
          if (job.status !== 'failed' && job.status !== 'cancelled' && job.status !== 'timed_out') {
            const upd = await env.DB.prepare(
              `UPDATE jobs SET status='failed', error_code=?, error_message=?, completed_at=? WHERE id=? AND status NOT IN ('failed','cancelled','timed_out','succeeded')`,
            ).bind(String(body.errorCode || 'GENERATION_FAILED').slice(0, 64), String(body.errorMessage || 'Generation failed.').slice(0, 300), Date.now(), job.id).run();
            if (upd.meta.changes === 1) {
              await refundQuota(env, job);
              if (body.errorCode === 'OUTPUT_MODERATION_BLOCKED') {
                await logModEvent(env, { sessionId: String(job.user_id || job.session_id || ''), stage: 'output', decision: 'reject', category: 'policy', reasonCode: 'OUTPUT_MODERATION_BLOCKED' });
              }
              if (body.workerId) {
                await env.DB.prepare(`UPDATE workers SET status='idle', jobs_failed=jobs_failed+1, last_heartbeat_at=? WHERE id=?`)
                  .bind(Date.now(), body.workerId).run();
              }
            }
          }
          return json({ ok: true, refunded: true });
        }
      }

      // --- ADMIN API (STRICT RBAC) ---
      if (method === 'POST' && pathname === '/api/admin/login') {
        const body = (await req.json().catch(() => ({}))) as { token?: string };
        if (!safeEqual(String(body.token || ''), env.ADMIN_TOKEN)) {
          return json({ code: 'INVALID_ADMIN_TOKEN', error: 'Invalid administrator token.' }, 401);
        }
        const tok = await signToken({ role: 'admin', exp: Date.now() + 12 * 3600 * 1000 }, env.SESSION_SECRET);
        // Mark operator browser visitor as internal test traffic
        const vHash = await computeVisitorHash(req, env);
        await env.DB.prepare(
          `INSERT INTO visitor_pings (visitor_hash, first_seen_at, last_seen_at, page_views, is_tester, is_internal, last_device)
           VALUES (?, ?, ?, 1, 1, 1, 'desktop')
           ON CONFLICT(visitor_hash) DO UPDATE SET is_internal = 1, last_seen_at = excluded.last_seen_at`,
        ).bind(vHash, Date.now(), Date.now()).run().catch(() => {});
        return json({ ok: true }, 200, { 'Set-Cookie': buildCookie(ADMIN_COOKIE, tok, 12 * 3600, req) });
      }

      if (method === 'POST' && pathname === '/api/admin/logout') {
        return json({ ok: true }, 200, { 'Set-Cookie': buildCookie(ADMIN_COOKIE, '', 0, req) });
      }

      if (pathname.startsWith('/api/admin/')) {
        const denied = await requireAdmin(req, env);
        if (denied) return denied;

        if (method === 'POST' && pathname === '/api/admin/worker-control') {
          const body = (await req.json().catch(() => ({}))) as { action?: string };
          if (body.action !== 'start' && body.action !== 'stop') {
            return json({ code: 'INVALID_ACTION', error: 'action must be "start" or "stop".' }, 400);
          }
          const desired = body.action === 'start' ? 'running' : 'stopped';
          await setSetting(env, 'worker_desired_state', desired);
          return json({ ok: true, workerDesiredState: desired });
        }

        if (method === 'POST' && pathname === '/api/admin/settings') {
          const body = (await req.json().catch(() => ({}))) as {
            intakeEnabled?: boolean;
            publicRegistrationEnabled?: boolean;
            freeQuotaDefault?: number;
            maxQueueDepth?: number;
            dailyJobLimit?: number;
            qualityPresets?: Partial<QualityPresetsMap>;
          };
          if (typeof body.intakeEnabled === 'boolean') {
            await setSetting(env, 'intake_enabled', body.intakeEnabled ? '1' : '0');
          }
          if (typeof body.publicRegistrationEnabled === 'boolean') {
            await setSetting(env, 'public_registration_enabled', body.publicRegistrationEnabled ? '1' : '0');
          }
          if (typeof body.freeQuotaDefault === 'number' && Number.isFinite(body.freeQuotaDefault)) {
            await setSetting(env, 'free_quota_default', String(Math.max(0, Math.min(50, Math.floor(body.freeQuotaDefault)))));
          }
          if (typeof body.maxQueueDepth === 'number' && Number.isFinite(body.maxQueueDepth)) {
            await setSetting(env, 'max_queue_depth', String(Math.max(1, Math.min(50, Math.floor(body.maxQueueDepth)))));
          }
          if (typeof body.dailyJobLimit === 'number' && Number.isFinite(body.dailyJobLimit)) {
            await setSetting(env, 'daily_job_limit', String(Math.max(1, Math.min(1000, Math.floor(body.dailyJobLimit)))));
          }
          if (body.qualityPresets && typeof body.qualityPresets === 'object') {
            const cur = await getQualityPresets(env);
            const next: QualityPresetsMap = {
              fast: { ...cur.fast, ...(body.qualityPresets.fast || {}) },
              standard: { ...cur.standard, ...(body.qualityPresets.standard || {}) },
              high: { ...cur.high, ...(body.qualityPresets.high || {}) },
            };
            await setSetting(env, 'quality_presets_json', JSON.stringify(next));
          }
          invalidatePricingCache();
          return json({
            ok: true,
            intakeEnabled: await getIntakeEnabled(env),
            limits: await getOperationalLimits(env),
            qualityPresets: await getQualityPresets(env),
          });
        }

        const userMatch = pathname.match(/^\/api\/admin\/users\/(usr_[a-zA-Z0-9_-]+)$/);
        if (method === 'POST' && userMatch) {
          const uid = userMatch[1];
          const existing = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(uid).first<UserRow>();
          if (!existing) return json({ code: 'NOT_FOUND', error: 'User not found.' }, 404);
          const body = (await req.json().catch(() => ({}))) as {
            freeLimit?: number;
            freeRemaining?: number;
            isInternal?: boolean;
            isBanned?: boolean;
          };
          const nextLimit = typeof body.freeLimit === 'number' && Number.isFinite(body.freeLimit)
            ? Math.max(0, Math.min(500, Math.floor(body.freeLimit)))
            : existing.free_limit;
          const nextRem = typeof body.freeRemaining === 'number' && Number.isFinite(body.freeRemaining)
            ? Math.max(0, Math.min(500, Math.floor(body.freeRemaining)))
            : existing.free_remaining;
          const nextInternal = typeof body.isInternal === 'boolean' ? (body.isInternal ? 1 : 0) : existing.is_internal;
          const nextBanned = typeof body.isBanned === 'boolean' ? (body.isBanned ? 1 : 0) : existing.is_banned;

          await env.DB.prepare(
            `UPDATE users SET free_limit=?, free_remaining=?, is_internal=?, is_banned=?, updated_at=? WHERE id=?`,
          ).bind(nextLimit, nextRem, nextInternal, nextBanned, Date.now(), uid).run();
          if (nextInternal !== existing.is_internal) {
            await env.DB.prepare('UPDATE jobs SET is_internal = ? WHERE user_id = ?')
              .bind(nextInternal, uid).run();
          }
          if (nextBanned === 1) {
            await env.DB.prepare('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
              .bind(Date.now(), uid).run();
          }
          const updated = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(uid).first<UserRow>())!;
          return json({ ok: true, user: serializeUser(updated) });
        }

        const jobAdminMatch = pathname.match(/^\/api\/admin\/jobs\/(job_[a-zA-Z0-9_-]+)$/);
        if (method === 'POST' && jobAdminMatch) {
          const jid = jobAdminMatch[1];
          const existingJob = await env.DB.prepare('SELECT id, is_internal FROM jobs WHERE id = ?').bind(jid).first<{ id: string; is_internal: number }>();
          if (!existingJob) return json({ code: 'NOT_FOUND', error: 'Job not found.' }, 404);
          const body = (await req.json().catch(() => ({}))) as { isInternal?: boolean };
          const nextInternal = typeof body.isInternal === 'boolean' ? (body.isInternal ? 1 : 0) : existingJob.is_internal;
          await env.DB.prepare('UPDATE jobs SET is_internal = ? WHERE id = ?').bind(nextInternal, jid).run();
          return json({ ok: true, jobId: jid, isInternal: Boolean(nextInternal) });
        }

        const reportMatch = pathname.match(/^\/api\/admin\/reports\/(rpt_[a-zA-Z0-9_-]+)$/);
        if (method === 'POST' && reportMatch) {
          const rid = reportMatch[1];
          const report = await env.DB.prepare('SELECT * FROM abuse_reports WHERE id = ?').bind(rid).first<{ id: string; job_id: string | null }>();
          if (!report) return json({ code: 'NOT_FOUND', error: 'Report not found.' }, 404);
          const body = (await req.json().catch(() => ({}))) as { status?: string; resolutionNote?: string; purgeJobAssets?: boolean };
          const status = ['open', 'investigating', 'resolved', 'dismissed'].includes(String(body.status || ''))
            ? String(body.status)
            : 'resolved';
          const note = body.resolutionNote ? String(body.resolutionNote).slice(0, 500) : null;
          const now = Date.now();
          let purged = false;

          if (body.purgeJobAssets && report.job_id) {
            const job = await env.DB.prepare('SELECT id, input_ext FROM jobs WHERE id = ?').bind(report.job_id).first<{ id: string; input_ext: string }>();
            if (job) {
              await relayFetch(env, `/objects/jobs/${job.id}/input.${job.input_ext}`, { method: 'DELETE' }).catch(() => {});
              await relayFetch(env, `/objects/jobs/${job.id}/preview.glb`, { method: 'DELETE' }).catch(() => {});
              await relayFetch(env, `/objects/jobs/${job.id}/full.glb`, { method: 'DELETE' }).catch(() => {});
              await env.DB.prepare('UPDATE jobs SET takedown_at = ? WHERE id = ?').bind(now, job.id).run();
              purged = true;
            }
          }

          await env.DB.prepare(
            `UPDATE abuse_reports SET status=?, resolution_note=?, resolved_at=?, resolved_by='admin' WHERE id=?`,
          ).bind(status, note, status === 'resolved' || status === 'dismissed' ? now : null, rid).run();
          return json({ ok: true, reportId: rid, status, purged });
        }

        if (method === 'POST' && pathname === '/api/admin/pricing') {
          const body = (await req.json().catch(() => ({}))) as { config?: PricingConfig; note?: string };
          const val = validatePricingConfig(body.config);
          if (!val.ok) {
            return json({ code: 'INVALID_PRICING', error: val.error }, 400);
          }
          const created = await createPricingVersion(env.DB, val.config, 'admin', String(body.note || 'Admin pricing update'));
          await setSetting(env, 'free_quota_default', String(val.config.freeMonthlyFast));
          invalidatePricingCache();
          return json({ ok: true, pricing: created });
        }

        if (method === 'POST' && pathname === '/api/admin/capacity') {
          const body = (await req.json().catch(() => ({}))) as {
            paidCredits30dCap?: number;
            ultraActiveLimit?: number;
            reservedFreeRetryMonthly?: number;
          };
          const limits = await getOperationalLimits(env);
          const reserved = typeof body.reservedFreeRetryMonthly === 'number' && Number.isFinite(body.reservedFreeRetryMonthly)
            ? Math.max(0, Math.min(limits.dailyJobLimit * 30, Math.floor(body.reservedFreeRetryMonthly)))
            : Math.floor(Number(await getSetting(env, 'reserved_free_retry_monthly', '300')));
          const maxSafeCap = Math.max(0, limits.dailyJobLimit * 30 - reserved);

          if (typeof body.paidCredits30dCap === 'number' && Number.isFinite(body.paidCredits30dCap)) {
            const nextCap = Math.floor(body.paidCredits30dCap);
            if (nextCap < 0 || nextCap > maxSafeCap) {
              return json(
                {
                  code: 'CAPACITY_CAP_EXCEEDS_SAFE_LIMIT',
                  error: `Paid 30-day credit cap (${nextCap}) exceeds safe ceiling (${maxSafeCap} = ${limits.dailyJobLimit * 30} monthly jobs - ${reserved} reserved for free/retries).`,
                },
                400,
              );
            }
            await setSetting(env, 'paid_credits_30d_cap', String(nextCap));
          }
          await setSetting(env, 'reserved_free_retry_monthly', String(reserved));
          if (typeof body.ultraActiveLimit === 'number' && Number.isFinite(body.ultraActiveLimit)) {
            await setSetting(env, 'ultra_active_limit', String(Math.max(0, Math.min(50, Math.floor(body.ultraActiveLimit)))));
          }
          invalidatePricingCache();
          const pricing = await getCurrentPricing(env.DB);
          return json({ ok: true, capacity: await computeCapacityState(env.DB, pricing.config, limits.dailyJobLimit) });
        }

        if (method === 'POST' && pathname === '/api/admin/payments/config') {
          const body = (await req.json().catch(() => ({}))) as {
            paymentMode?: 'mainnet_live' | 'paused';
            recipientAddress?: string;
          };
          if (body.paymentMode === 'mainnet_live' || body.paymentMode === 'paused') {
            await setSetting(env, 'payment_mode', body.paymentMode);
            await setSetting(env, 'mainnet_payments_enabled', body.paymentMode === 'mainnet_live' ? '1' : '0');
          }
          const currentCfg = await getPaymentNetworksConfig(env.DB);
          if (body.recipientAddress) {
            const addr = body.recipientAddress.trim();
            if (!isSafeRecipientAddress(addr)) {
              return json({ code: 'UNSAFE_RECIPIENT', error: 'Invalid, zero, or burn recipient address rejected.' }, 400);
            }
            currentCfg.recipientAddress = addr;
            await setSetting(env, 'payment_networks_config_json', JSON.stringify(currentCfg));
          }
          invalidatePricingCache();
          return json({
            ok: true,
            paymentMode: await getSetting(env, 'payment_mode', 'mainnet_live'),
            recipientAddress: currentCfg.recipientAddress,
            chains: Object.keys(currentCfg.chains),
          });
        }

        const anomMatch = pathname.match(/^\/api\/admin\/payments\/anomalies\/(pan_[a-zA-Z0-9_-]+)$/);
        if (method === 'POST' && anomMatch) {
          const aid = anomMatch[1];
          const body = (await req.json().catch(() => ({}))) as { status?: string; resolutionNote?: string };
          const status = ['open', 'investigating', 'refunded_manual', 'resolved', 'dismissed'].includes(String(body.status || ''))
            ? String(body.status)
            : 'resolved';
          await env.DB.prepare(
            'UPDATE payment_anomalies SET status = ?, resolution_note = ?, resolved_at = ? WHERE id = ?',
          ).bind(status, String(body.resolutionNote || '').slice(0, 500), Date.now(), aid).run();
          return json({ ok: true, id: aid, status });
        }

        if (method === 'POST' && pathname === '/api/admin/ads') {
          const body = (await req.json().catch(() => ({}))) as { enabled?: boolean; provider?: string; slots?: unknown[] };
          const nextAds = {
            enabled: Boolean(body.enabled),
            provider: String(body.provider || 'none').slice(0, 32),
            slots: Array.isArray(body.slots) ? body.slots.slice(0, 6) : [],
          };
          await setSetting(env, 'ads_config_json', JSON.stringify(nextAds));
          return json({ ok: true, adsConfig: nextAds });
        }

        if (method === 'GET' && pathname === '/api/admin/metrics') {
          await sweepTimedOutJobs(env).catch(() => {});
          const nowTs = Date.now();
          const todayStart = startOfUtcDayMs(nowTs);
          const limits = await getOperationalLimits(env);
          const pricing = await getCurrentPricing(env.DB);
          const pricingHistory = await getPricingHistory(env.DB, 15);
          const capacity = await computeCapacityState(env.DB, pricing.config, limits.dailyJobLimit, nowTs);
          const paymentMode = await getSetting(env, 'payment_mode', 'mainnet_live');
          const mainnetEnabled = paymentMode === 'mainnet_live';
          const netCfg = await getPaymentNetworksConfig(env.DB, env.PAYMENT_RPC_OVERRIDE_URL);
          let adsConfig = { enabled: false, provider: 'none', slots: [] as unknown[] };
          try {
            const rawAds = await getSetting(env, 'ads_config_json', '');
            if (rawAds) adsConfig = JSON.parse(rawAds);
          } catch {
            // keep disabled default
          }
          const intakeEnabledVal = await getIntakeEnabled(env);
          const workerDesiredState = await getWorkerDesiredState(env);

          const cntRows = (await env.DB.prepare('SELECT status, COUNT(*) AS cnt FROM jobs GROUP BY status').all()).results as { status: string; cnt: number }[];
          const counts: Record<string, number> = { total: 0, queued: 0, processing: 0, succeeded: 0, failed: 0, cancelled: 0, timed_out: 0 };
          for (const r of cntRows) { counts[r.status] = Number(r.cnt); counts.total += Number(r.cnt); }
          const term = counts.succeeded + counts.failed + counts.timed_out;
          const successRate = term > 0 ? Number(((counts.succeeded / term) * 100).toFixed(1)) : 100;

          const jobsToday = Number(
            (await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE created_at >= ? AND status NOT IN ('failed','cancelled','timed_out')`).bind(todayStart).first<{ cnt: number }>())?.cnt || 0,
          );
          const jobsInternal = Number(
            (await env.DB.prepare(
              `SELECT COUNT(*) AS cnt
               FROM jobs j
               LEFT JOIN users u ON u.id = j.user_id
               WHERE COALESCE(j.is_internal, 0) = 1 OR COALESCE(u.is_internal, 0) = 1`,
            ).first<{ cnt: number }>())?.cnt || 0,
          );
          const jobsReal = Math.max(0, counts.total - jobsInternal);

          const tierRows = (await env.DB.prepare(`SELECT quality_tier, COUNT(*) AS cnt FROM jobs GROUP BY quality_tier`).all()).results as { quality_tier: string; cnt: number }[];
          const jobsByTier: Record<string, number> = { fast: 0, standard: 0, high: 0 };
          for (const r of tierRows) jobsByTier[r.quality_tier || 'fast'] = Number(r.cnt);

          const modRows = (await env.DB.prepare('SELECT decision, category, COUNT(*) AS cnt FROM moderation_events GROUP BY decision, category').all()).results as { decision: string; category: string | null; cnt: number }[];
          const moderation = { allow: 0, reject: 0, error: 0, byCategory: {} as Record<string, number> };
          for (const r of modRows) {
            if (r.decision === 'allow') moderation.allow += Number(r.cnt);
            else if (r.decision === 'reject') { moderation.reject += Number(r.cnt); const k = r.category || 'other'; moderation.byCategory[k] = (moderation.byCategory[k] || 0) + Number(r.cnt); }
            else moderation.error += Number(r.cnt);
          }

          const workersRaw = (await env.DB.prepare('SELECT * FROM workers ORDER BY MAX(COALESCE(last_heartbeat_at,0), COALESCE(supervisor_heartbeat_at,0)) DESC').all()).results as Record<string, unknown>[];
          const workers = workersRaw.map((w) => ({
            id: w.id,
            modelAdapter: w.model_adapter,
            status: w.status,
            online: nowTs - Number(w.last_heartbeat_at || 0) <= 25000,
            lastHeartbeatAt: Number(w.last_heartbeat_at || 0),
            supervisorOnline: nowTs - Number(w.supervisor_heartbeat_at || 0) <= 25000,
            supervisorHeartbeatAt: Number(w.supervisor_heartbeat_at || 0),
            supervisorState: w.supervisor_state || 'unknown',
            workerPid: w.worker_pid || null,
            lastError: w.last_error || null,
            jobsCompleted: Number(w.jobs_completed || 0),
            jobsFailed: Number(w.jobs_failed || 0),
            gpuStats: safeParseJson(w.gpu_stats_json),
          }));

          const visRow = await env.DB.prepare(
            `SELECT COUNT(*) AS unique_total,
                    SUM(CASE WHEN COALESCE(is_internal,0) = 0 THEN 1 ELSE 0 END) AS real_total,
                    SUM(CASE WHEN COALESCE(is_internal,0) = 1 THEN 1 ELSE 0 END) AS internal_total,
                    COALESCE(SUM(CASE WHEN COALESCE(is_internal,0) = 0 THEN page_views ELSE 0 END), 0) AS page_views,
                    COALESCE(SUM(CASE WHEN COALESCE(is_internal,0) = 1 THEN page_views ELSE 0 END), 0) AS internal_page_views,
                    SUM(CASE WHEN COALESCE(is_internal,0) = 0 AND last_seen_at > ? THEN 1 ELSE 0 END) AS real_24h,
                    SUM(CASE WHEN COALESCE(is_internal,0) = 0 AND last_seen_at > ? THEN 1 ELSE 0 END) AS last_7d,
                    SUM(CASE WHEN COALESCE(is_internal,0) = 0 AND last_device = 'mobile' THEN 1 ELSE 0 END) AS mobile_cnt,
                    SUM(CASE WHEN COALESCE(is_internal,0) = 0 AND last_device = 'desktop' THEN 1 ELSE 0 END) AS desktop_cnt,
                    SUM(CASE WHEN COALESCE(is_internal,0) = 0 AND COALESCE(last_device, '') NOT IN ('mobile', 'desktop') THEN 1 ELSE 0 END) AS other_device_cnt
             FROM visitor_pings`,
          ).bind(nowTs - 86400_000, nowTs - 7 * 86400_000).first<Record<string, number>>();

          const userStatsRow = await env.DB.prepare(
            `SELECT COUNT(*) AS total_users,
                    SUM(CASE WHEN is_internal = 0 THEN 1 ELSE 0 END) AS real_users,
                    SUM(CASE WHEN is_internal = 1 THEN 1 ELSE 0 END) AS internal_users,
                    SUM(CASE WHEN is_banned = 1 THEN 1 ELSE 0 END) AS banned_users,
                    SUM(CASE WHEN is_internal = 0 AND last_login_at > ? THEN 1 ELSE 0 END) AS active_24h,
                    SUM(CASE WHEN is_internal = 0 AND last_login_at > ? THEN 1 ELSE 0 END) AS active_7d
             FROM users`,
          ).bind(nowTs - 86400_000, nowTs - 7 * 86400_000).first<Record<string, number>>();

          const usersRaw = (await env.DB.prepare('SELECT * FROM users ORDER BY last_login_at DESC LIMIT 50').all()).results as unknown as UserRow[];
          const users = usersRaw.map(serializeUser);

          const dlRow = await env.DB.prepare(
            `SELECT SUM(CASE WHEN d.asset_type='full_pbr' AND COALESCE(j.is_internal,0)=0 AND COALESCE(u.is_internal,0)=0 AND COALESCE(d.session_id,'') != '__admin__' THEN 1 ELSE 0 END) AS full_dl,
                    COUNT(DISTINCT CASE WHEN d.asset_type='full_pbr' AND COALESCE(j.is_internal,0)=0 AND COALESCE(u.is_internal,0)=0 AND COALESCE(d.session_id,'') != '__admin__' THEN d.job_id END) AS unique_jobs_dl,
                    SUM(CASE WHEN d.asset_type='full_pbr' AND (COALESCE(j.is_internal,0)=1 OR COALESCE(u.is_internal,0)=1 OR COALESCE(d.session_id,'') = '__admin__') THEN 1 ELSE 0 END) AS internal_full_dl,
                    SUM(CASE WHEN d.asset_type='sample_pbr' AND COALESCE(u.is_internal,0)=0 AND COALESCE(d.session_id,'') != '__admin__' THEN 1 ELSE 0 END) AS sample_dl
             FROM download_events d
             LEFT JOIN jobs j ON j.id = d.job_id
             LEFT JOIN users u ON u.id = COALESCE(j.user_id, d.session_id)`,
          ).first<Record<string, number>>();

          const durRows = (
            await env.DB.prepare(
              `SELECT (completed_at - claimed_at) AS dur_ms FROM jobs WHERE status='succeeded' AND completed_at IS NOT NULL AND claimed_at IS NOT NULL ORDER BY dur_ms ASC`,
            ).all()
          ).results as { dur_ms: number }[];
          const durs = durRows.map((d) => Number(d.dur_ms || 0)).filter((d) => d > 0);
          const latency = {
            avgSec: durs.length > 0 ? Number((durs.reduce((a, b) => a + b, 0) / durs.length / 1000).toFixed(1)) : 0,
            p50Sec: durs.length > 0 ? Number((durs[Math.floor(durs.length * 0.5)] / 1000).toFixed(1)) : 0,
            p95Sec: durs.length > 0 ? Number((durs[Math.min(durs.length - 1, Math.floor(durs.length * 0.95))] / 1000).toFixed(1)) : 0,
          };

          const failRows = (
            await env.DB.prepare(
              `SELECT COALESCE(error_code, 'UNKNOWN') AS code, COUNT(*) AS cnt FROM jobs WHERE status IN ('failed','timed_out','cancelled') GROUP BY code`,
            ).all()
          ).results as { code: string; cnt: number }[];
          const failureReasons: Record<string, number> = {};
          for (const r of failRows) failureReasons[r.code] = Number(r.cnt || 0);

          const reportsRaw = (
            await env.DB.prepare(
              `SELECT id, job_id, report_type, description, contact, status, resolution_note, resolved_at, created_at FROM abuse_reports ORDER BY created_at DESC LIMIT 30`,
            ).all()
          ).results as Record<string, unknown>[];
          const reports = reportsRaw.map((r) => ({
            id: r.id,
            jobId: r.job_id,
            reportType: r.report_type,
            description: r.description,
            contact: r.contact,
            status: r.status,
            resolutionNote: r.resolution_note || null,
            resolvedAt: r.resolved_at || null,
            createdAt: r.created_at,
          }));

          const recentRaw = (
            await env.DB.prepare(
              `SELECT j.id, j.user_id, j.is_internal,
                      CASE WHEN COALESCE(j.is_internal, 0) = 1 OR COALESCE(u.is_internal, 0) = 1 THEN 1 ELSE 0 END AS effective_is_internal,
                      u.display_name AS user_display_name, u.email AS user_email,
                      j.status, j.quality_tier, j.entitlement, j.model_adapter, j.error_code, j.preview_size, j.full_size, j.takedown_at, j.created_at, j.claimed_at, j.completed_at
               FROM jobs j
               LEFT JOIN users u ON u.id = j.user_id
               ORDER BY j.created_at DESC LIMIT 30`,
            ).all()
          ).results as Record<string, unknown>[];
          const recentJobs = recentRaw.map((j) => ({
            id: j.id,
            userId: j.user_id || null,
            userDisplayName: j.user_display_name || null,
            userEmail: j.user_email || null,
            isInternal: Boolean(j.effective_is_internal),
            status: j.status,
            qualityTier: j.quality_tier || 'fast',
            entitlement: j.entitlement,
            modelAdapter: j.model_adapter,
            errorCode: j.error_code,
            previewSize: j.preview_size,
            fullSize: j.full_size,
            removed: Boolean(j.takedown_at),
            durationSec: j.completed_at && j.claimed_at ? Number(((Number(j.completed_at) - Number(j.claimed_at)) / 1000).toFixed(1)) : null,
            createdAt: j.created_at,
          }));

          const paymentOrdersRaw = (
            await env.DB.prepare(
              `SELECT id, user_id, order_type, plan_code, pricing_version, credits_to_grant, topup_micro_to_grant, token_symbol, amount_micro, chain_id, tx_hash, confirmations, status, error_code, error_message, is_testnet, created_at, fulfilled_at
               FROM payment_orders ORDER BY created_at DESC LIMIT 50`,
            ).all()
          ).results as Record<string, unknown>[];
          const paymentOrders = paymentOrdersRaw.map((o) => ({
            id: o.id,
            userId: o.user_id,
            orderType: o.order_type,
            planCode: o.plan_code,
            pricingVersion: Number(o.pricing_version || 1),
            creditsToGrant: Number(o.credits_to_grant || 0),
            topupFormatted: formatMicro(Number(o.topup_micro_to_grant || 0)),
            tokenSymbol: o.token_symbol,
            amountFormatted: formatMicro(Number(o.amount_micro || 0)),
            chainId: o.chain_id,
            txHash: o.tx_hash || null,
            confirmations: Number(o.confirmations || 0),
            status: o.status,
            errorCode: o.error_code || null,
            errorMessage: o.error_message || null,
            isTestnet: Boolean(o.is_testnet),
            createdAt: Number(o.created_at || 0),
            fulfilledAt: o.fulfilled_at ? Number(o.fulfilled_at) : null,
          }));

          const anomaliesRaw = (
            await env.DB.prepare(
              'SELECT * FROM payment_anomalies ORDER BY created_at DESC LIMIT 40',
            ).all()
          ).results as Record<string, unknown>[];
          const paymentAnomalies = anomaliesRaw.map((a) => ({
            id: a.id,
            orderId: a.order_id || null,
            userId: a.user_id || null,
            chainId: a.chain_id || null,
            txHash: a.tx_hash || null,
            anomalyType: a.anomaly_type,
            expectedJson: a.expected_json || null,
            actualJson: a.actual_json || null,
            status: a.status,
            resolutionNote: a.resolution_note || null,
            resolvedAt: a.resolved_at ? Number(a.resolved_at) : null,
            createdAt: Number(a.created_at || 0),
          }));

          const memSummaryRows = (
            await env.DB.prepare(
              `SELECT membership_tier, COUNT(*) AS cnt FROM users WHERE membership_tier != 'free' AND membership_expires_at > ? GROUP BY membership_tier`,
            ).bind(nowTs).all()
          ).results as { membership_tier: string; cnt: number }[];
          const membershipsSummary: Record<string, number> = { plus: 0, pro: 0, ultra: 0 };
          for (const r of memSummaryRows) membershipsSummary[r.membership_tier] = Number(r.cnt || 0);

          const rlRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM rate_limit_events WHERE created_at > ?').bind(nowTs - 86400_000).first<{ cnt: number }>();
          const onlineCount = workers.filter((w) => w.online).length;
          const busyCount = workers.filter((w) => w.online && (w.status === 'busy' || w.status === 'yielding_gpu')).length;
          const serviceStatus = computeServiceStatus(intakeEnabledVal, onlineCount > 0, counts.queued + counts.processing, busyCount);

          return json({
            generatedAt: nowTs,
            serviceStatus,
            intakeEnabled: intakeEnabledVal,
            publicRegistrationEnabled: limits.publicRegistrationEnabled,
            googleOAuthConfigured,
            paymentsEnabled: mainnetEnabled,
            mainnetPaymentsEnabled: mainnetEnabled,
            paymentMode,
            paymentConfig: {
              recipientAddress: netCfg.recipientAddress,
              chains: Object.values(netCfg.chains).map((c) => ({
                chainId: c.chainId,
                chainName: c.chainName,
                shortName: c.shortName,
                minConfirmations: c.minConfirmations,
                explorerUrl: c.explorerUrl,
                tokens: c.tokens,
              })),
            },
            pricingVersion: pricing.version,
            pricingConfig: pricing.config,
            pricingHistory,
            capacity,
            membershipsSummary,
            paymentOrders,
            paymentAnomalies,
            adsConfig,
            workerDesiredState,
            freeQuotaDefault: limits.freeQuotaDefault,
            maxQueueDepth: limits.maxQueueDepth,
            dailyJobLimit: limits.dailyJobLimit,
            jobsToday,
            jobsReal,
            jobsInternal,
            jobsByTier,
            gpuConcurrency: 1,
            queueDepth: counts.queued + counts.processing,
            policyRegion: env.POLICY_REGION || 'sg_strict',
            territoryRestrictedPolicy: 'EU27+UK+KR',
            rateLimitEvents24h: Number(rlRow?.cnt || 0),
            qualityPresets: await getQualityPresets(env),
            counts,
            successRate,
            failureReasons,
            latency,
            visitors: {
              uniqueRealVisitors: Number(visRow?.real_total || 0),
              internalVisitors: Number(visRow?.internal_total || 0),
              last24hVisitors: Number(visRow?.real_24h || 0),
              last7dVisitors: Number(visRow?.last_7d || 0),
              totalPageViews: Number(visRow?.page_views || 0),
              internalPageViews: Number(visRow?.internal_page_views || 0),
              desktopVisitors: Number(visRow?.desktop_cnt || 0),
              mobileVisitors: Number(visRow?.mobile_cnt || 0),
              otherDeviceVisitors: Number(visRow?.other_device_cnt || 0),
            },
            userStats: {
              totalUsers: Number(userStatsRow?.total_users || 0),
              realUsers: Number(userStatsRow?.real_users || 0),
              internalUsers: Number(userStatsRow?.internal_users || 0),
              bannedUsers: Number(userStatsRow?.banned_users || 0),
              active24h: Number(userStatsRow?.active_24h || 0),
              active7d: Number(userStatsRow?.active_7d || 0),
            },
            users,
            downloads: {
              generatedFullDownloads: Number(dlRow?.full_dl || 0),
              uniqueJobsDownloaded: Number(dlRow?.unique_jobs_dl || 0),
              internalFullDownloads: Number(dlRow?.internal_full_dl || 0),
              sampleDownloads: Number(dlRow?.sample_dl || 0),
            },
            moderation,
            reports,
            workers,
            recentJobs,
          });
        }
      }

      if (pathname.startsWith('/api/')) return json({ code: 'NOT_FOUND', error: 'API endpoint not found.' }, 404);

      // Territory compliance gate on generated GLB samples (EU27 + UK + KR + unknown regions excluded)
      if (pathname.startsWith('/samples/') && pathname.toLowerCase().endsWith('.glb')) {
        const territory = getTerritory(req, env);
        if (territory.restricted) {
          return territoryDeniedResponse(territory.reason);
        }
      }

      if (env.ASSETS) {
        const assetRes = await env.ASSETS.fetch(req);
        if (pathname.startsWith('/assets/')) {
          const h = new Headers(assetRes.headers);
          h.set('Cache-Control', 'public, max-age=31536000, immutable');
          return new Response(assetRes.body, { status: assetRes.status, headers: h });
        }
        if (pathname.startsWith('/samples/')) {
          const h = new Headers(assetRes.headers);
          if (pathname.toLowerCase().endsWith('.glb')) {
            h.set('Cache-Control', 'private, max-age=3600');
            h.set('Vary', 'X-Real-Client-Country, CF-IPCountry');
          } else if (pathname.toLowerCase().endsWith('.json')) {
            h.set('Cache-Control', 'no-cache, must-revalidate');
          } else {
            h.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
          }
          return new Response(assetRes.body, { status: assetRes.status, headers: h });
        }
        if (pathname.startsWith('/admin')) {
          const h = new Headers(assetRes.headers);
          h.set('Cache-Control', 'no-store');
          h.set('X-Robots-Tag', 'noindex, nofollow');
          return new Response(assetRes.body, { status: assetRes.status, headers: h });
        }
        if ((assetRes.headers.get('content-type') || '').includes('text/html')) {
          const h = new Headers(assetRes.headers);
          h.set('Cache-Control', 'no-cache, must-revalidate');
          return new Response(assetRes.body, { status: assetRes.status, headers: h });
        }
        return assetRes;
      }
      return json({ error: 'Not found' }, 404);
    } catch (err) {
      console.error('[cf-worker error]', method, pathname, err instanceof Error ? err.message : String(err));
      return json({ code: 'INTERNAL_ERROR', error: 'Internal server error.' }, 500);
    }
  },
};
