import crypto from 'node:crypto';

/**
 * Signs a JSON payload as base64url(payload).base64url(hmac-sha256).
 */
export function signToken(payload, secret) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

/**
 * Verifies an HMAC-SHA256 signed token with constant-time comparison and optional expiry check.
 */
export function verifyToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  if (!data || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (payload.exp && Date.now() > Number(payload.exp)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function timingSafeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

const BASE32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function generateRecoveryCode() {
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += BASE32[bytes[i] % BASE32.length];
    if (i === 3 || i === 7) out += '-';
  }
  return `MF-${out}`;
}

export function parseCookies(cookieHeader = '') {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

/**
 * Extracts PNG/JPEG/WebP dimensions purely from binary headers (no native image library required).
 */
function parsePngDimensions(buf) {
  if (buf.length < 24) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

function parseJpegDimensions(buf) {
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    if (offset + 4 >= buf.length) break;
    const segLen = buf.readUInt16BE(offset + 2);
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (offset + 9 <= buf.length) {
        return {
          height: buf.readUInt16BE(offset + 5),
          width: buf.readUInt16BE(offset + 7),
        };
      }
      return null;
    }
    offset += 2 + Math.max(segLen, 2);
  }
  return null;
}

function parseWebpDimensions(buf) {
  if (buf.length < 30) return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { width, height };
  }
  if (chunk === 'VP8L' && buf.length >= 25) {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height };
  }
  return null;
}

/**
 * Validates uploaded image binary strictly by magic bytes, size, and pixel dimensions.
 * Rejects SVG, HTML, executables, tiny garbage, or oversized images.
 */
export function validateUploadedImage(buffer, maxBytes = 10 * 1024 * 1024, maxDim = 4096, maxPixels = 16_777_216) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (buf.length < 64) {
    return { ok: false, code: 'IMAGE_TOO_SMALL', error: 'Image file is empty or too small.' };
  }
  if (buf.length > maxBytes) {
    return {
      ok: false,
      code: 'IMAGE_TOO_LARGE',
      error: `Image exceeds the maximum size limit of ${Math.round(maxBytes / 1024 / 1024)} MB.`,
    };
  }

  let mime = null;
  let ext = null;
  let dims = null;

  // PNG magic: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    mime = 'image/png';
    ext = 'png';
    dims = parsePngDimensions(buf);
  }
  // JPEG magic: FF D8 FF
  else if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    mime = 'image/jpeg';
    ext = 'jpg';
    dims = parseJpegDimensions(buf);
  }
  // WebP magic: RIFF....WEBP
  else if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    mime = 'image/webp';
    ext = 'webp';
    dims = parseWebpDimensions(buf);
  } else {
    return {
      ok: false,
      code: 'UNSUPPORTED_IMAGE_FORMAT',
      error: 'Only valid PNG, JPEG, and WebP images are accepted (SVG/HTML/scripts are rejected).',
    };
  }

  if (dims) {
    if (dims.width < 64 || dims.height < 64) {
      return {
        ok: false,
        code: 'IMAGE_DIMENSIONS_TOO_SMALL',
        error: `Image dimensions (${dims.width}×${dims.height}) are too small. Minimum is 64×64 px.`,
      };
    }
    if (dims.width > maxDim || dims.height > maxDim || dims.width * dims.height > maxPixels) {
      return {
        ok: false,
        code: 'IMAGE_DIMENSIONS_TOO_LARGE',
        error: `Image dimensions (${dims.width}×${dims.height}) exceed the maximum of ${maxDim}×${maxDim} px.`,
      };
    }
  }

  return {
    ok: true,
    mime,
    ext,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
    size: buf.length,
    sha256: sha256Hex(buf),
  };
}

/**
 * Simple sliding-window in-memory rate limiter for fast abuse prevention.
 */
export class SlidingWindowRateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  check(key, limit, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const list = (this.buckets.get(key) || []).filter((t) => t > cutoff);
    if (list.length >= limit) {
      this.buckets.set(key, list);
      const retryAfterSec = Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
      return { allowed: false, retryAfterSec, remaining: 0 };
    }
    list.push(now);
    this.buckets.set(key, list);
    return { allowed: true, retryAfterSec: 0, remaining: Math.max(0, limit - list.length) };
  }

  prune(maxAgeMs = 2 * 60 * 60 * 1000) {
    const cutoff = Date.now() - maxAgeMs;
    for (const [k, list] of this.buckets.entries()) {
      const kept = list.filter((t) => t > cutoff);
      if (kept.length === 0) this.buckets.delete(k);
      else this.buckets.set(k, kept);
    }
  }
}
