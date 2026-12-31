# Privacy & Security Guide

How MeshForge Studio handles user data, secrets, and content safety — and what the public template deliberately leaves out.

## 1. User Data & Retention

- **Private isolated per-job storage**: all uploads and generated GLBs live under `storage/jobs/<jobId>/` (control plane) or the relay's `STORAGE_ROOT` (Worker mode) — never inside `public/`.
- **24h TTL**: jobs and their private files auto-purge after `JOB_TTL_HOURS` (default 24). Admin complaint/takedown "Purge" deletes input/preview/full files immediately.
- **No identity export**: public files contain zero user records. The admin console reports aggregate counts, success rates, avg/p50/p95 latency, worker health, and job metadata only — no private user images, filenames, or raw IPs.
- **Anonymous guest deduplication limitation**: server-signed cookies + IP/UA hashing + rate limits deter casual abuse; anonymous guests cannot be 100% deduplicated across devices without stronger identity verification. This is acknowledged honestly in the UI copy.

## 2. Secrets Handling

- Every secret is injected at runtime (`wrangler secret put`, `.env`, or systemd `EnvironmentFile`) — **no secret is committed or printed to logs**.
- Secrets in use: `SESSION_SECRET`, `DOWNLOAD_TOKEN_SECRET`, `WORKER_SECRET`, `WORKER_CONTROL_SECRET`, `ADMIN_TOKEN`, `RELAY_STORAGE_SECRET`, `MODERATOR_SECRET`, `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, optional `EDGE_PROXY_SECRET`.
- The repo ships **no owner wallet, no account/database IDs, no private endpoints, and no owner email**. The payment recipient is configured at runtime via `POST /api/admin/payments/config` (see [DEPLOYMENT.md](DEPLOYMENT.md)).

## 3. Session & Download Security

- **Session-bound short-lived download tokens**: `POST /api/jobs/:id/download-token` issues a 120s HMAC-SHA256 token bound to `{ jobId, sessionId }`. Forwarding the link to another browser/session returns `403`; expired tokens return `401`.
- **Strict preview vs full separation**: `preview.glb` is stripped of all `images`, `textures`, `samplers`, and unused `bufferViews` via `stripGlbToClayPreview()`. Paid PBR files cannot leak through preview endpoints.
- **Upload validation**: strict magic-byte + header dimension checks for PNG, JPEG, and WebP (≤ 10 MB, 64×64 to 8192×8192 px). SVG/HTML/script uploads are rejected (`400`).
- **Idempotency**: `Idempotency-Key` + SHA-256 input hashing prevent double-deduction on retries; failed/cancelled/timed-out jobs auto-refund quota.

## 4. Content Moderation (fail-closed)

- Dual moderation: input image pre-queue + baked PBR texture post-generation, via the optional local moderator (NSFW detector + CLIP policy).
- **Fail-closed**: if the moderator is unreachable, the job is rejected rather than passed through.
- Policy region configurable (`POLICY_REGION`, e.g. `sg_strict`); real human photos can be blocked by policy.

## 5. Territory & License Enforcement

- Generated GLB downloads and sample browsing are territory-gated where the active model license requires it (HTTP `451` for restricted regions).
- Unknown region (`ZZ`) fails closed (`451`) — it never silently falls back to the server's own country.
- The trusted edge proxy (`X-Real-Client-Country` + `X-Edge-Proxy-Secret`) is only honored for hostnames listed in `ALLOWED_PROXY_HOSTS`; spoofed headers from other sources are ignored.

## 6. Payments Guardrails

- **Testnet-only by default**: allowed chains are Sepolia / Base Sepolia / Polygon Amoy / local Hardhat; mainnet is hard-rejected (`400 MAINNET_FORBIDDEN`) in the MVP module. Default sink is the zero-value burn address.
- **Mainnet module (optional)**: 4-chain USDT/USDC module stays inert until an owner wallet is configured; zero seed phrases, zero private keys, zero real payout wallets are ever requested or stored by the frontend.
- **No disguised donations**: the Voluntary Support modal is strictly separated from paid unlocks and grants no credits.

## 7. Admin Console RBAC

- `/admin` and `/api/admin/*` require `ADMIN_TOKEN` (Bearer) — `401` unauthenticated, `403` for regular Google users.
- Emergency controls: Pause Intake (`503 INTAKE_CLOSED` without stopping in-flight jobs), Pause Sign-Ups, worker start/stop with graceful SIGUSR1 drain, quota/limit tuning, account ban/unban (banning revokes active sessions), complaints & takedown queue.

## 8. What the Public Repo Deliberately Excludes

Real config with account/database IDs, OAuth/API secrets, signing keys, private endpoints/IPs, owner email, wallet/payment addresses, visitor/job/user records, uploaded pictures/models, logs, exports, private screenshots, backups, test credentials, git history, and binaries with embedded personal information. Environment-specific paths and endpoints are replaced with placeholders and env-driven defaults.