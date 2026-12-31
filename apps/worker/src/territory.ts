/**
 * Trusted territory resolution for To3D V5.
 *
 * Rules:
 * - Only trusts X-Real-Client-Country when X-Edge-Proxy-Secret matches EDGE_PROXY_SECRET.
 * - When request arrives via trusted Singapore Nginx proxy, NEVER falls back to req.cf.country
 *   (because req.cf.country is always SG — the Singapore VPS egress IP).
 * - Unknown / missing / ZZ / XX / T1 / malformed region codes are safely treated as restricted
 *   (reason: 'unknown_region') so license compliance never fails open.
 * - EU27 + GB/UK + KR are restricted (reason: 'license_excluded').
 */

export const RESTRICTED_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'GB', 'UK', 'KR',
]);

export interface TerritoryDecision {
  countryCode: string;
  restricted: boolean;
  reason: 'allowed' | 'license_excluded' | 'unknown_region';
  source: 'trusted_edge_proxy' | 'cloudflare_edge';
}

export function normalizeIsoCountry(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return '';
  if (code === 'ZZ' || code === 'XX' || code === 'T1') return '';
  return code;
}

export function resolveTerritory(req: Request, isTrustedProxy: boolean): TerritoryDecision {
  const source: TerritoryDecision['source'] = isTrustedProxy ? 'trusted_edge_proxy' : 'cloudflare_edge';
  const rawCountry = isTrustedProxy
    ? req.headers.get('X-Real-Client-Country')
    : (req as Request & { cf?: { country?: string } }).cf?.country;

  const countryCode = normalizeIsoCountry(rawCountry);
  if (!countryCode) {
    return {
      countryCode: 'ZZ',
      restricted: true,
      reason: 'unknown_region',
      source,
    };
  }
  if (RESTRICTED_COUNTRIES.has(countryCode)) {
    return {
      countryCode,
      restricted: true,
      reason: 'license_excluded',
      source,
    };
  }
  return {
    countryCode,
    restricted: false,
    reason: 'allowed',
    source,
  };
}
