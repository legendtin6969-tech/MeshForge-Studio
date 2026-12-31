# Deployment Guide — MeshForge Studio

> **Archived template; not production-validated.** Target topology: Cloudflare Worker + Static Assets + D1 (free tier) as the public control plane, optionally fronted by your own reverse proxy (nginx + Let's Encrypt + GeoIP) on a small VPS for territory enforcement and private artifact relay. An optional outbound-only GPU worker daemon runs on your own GPU workstation. Everything below is placeholder-driven — no deployment-specific hostnames, IDs, or secrets are baked into the repo.

## Architecture

```
Browser (Desktop / Mobile, 10 languages + AR RTL)
    │ HTTPS
    ▼
Cloudflare Worker + Static Assets + D1 (FREE TIER)
    ├── Google OAuth 2.0 + OIDC PKCE (RS256 JWKS verification)
    ├── Private Relay & Fail-Closed Moderation (your VPS, 24h TTL, $0 R2)
    ▲
    │ Outbound HTTPS ONLY via https://<relay-host>/_meshforge_cf
    │   • Worker channel: Bearer WORKER_SECRET
    │   • Supervisor channel: Bearer WORKER_CONTROL_SECRET
GPU Workstation (zero inbound ports, zero SSH, zero public :8195)
    ├── systemd --user: meshforge-supervisor.service (Linger=yes, Restart=always)
    │     └── manages ONLY apps/gpu-worker/src/index.mjs (SIGUSR1 graceful drain)
    └── Local Hunyuan3D service (127.0.0.1:8195, /meshforge/generate_tiered)
```

## Local Development

```bash
cp .env.example .env
pnpm install
pnpm build          # builds apps/web (tsc --noEmit + vite build)
pnpm test           # full E2E security/quota suite (mock adapter, in-memory D1)
pnpm start:server   # control plane + frontend on http://127.0.0.1:8788
MODEL_ADAPTER=mock pnpm start:worker   # fully local demo pipeline
```

## Build, Migrate & Deploy (Cloudflare)

```bash
pnpm typecheck:worker
pnpm build

# 1. Create the D1 database once, then copy the printed id into your wrangler.toml
npx wrangler d1 create meshforge-db --config apps/worker/wrangler.toml.example

# 2. Apply schema migrations
npx wrangler d1 migrations apply meshforge-db --remote --config apps/worker/wrangler.toml

# 3. Set secrets (NEVER commit real values)
npx wrangler secret put SESSION_SECRET        --config apps/worker/wrangler.toml
npx wrangler secret put DOWNLOAD_TOKEN_SECRET --config apps/worker/wrangler.toml
npx wrangler secret put WORKER_SECRET         --config apps/worker/wrangler.toml
npx wrangler secret put ADMIN_TOKEN           --config apps/worker/wrangler.toml
npx wrangler secret put RELAY_STORAGE_SECRET  --config apps/worker/wrangler.toml   # optional relay
npx wrangler secret put WORKER_CONTROL_SECRET --config apps/worker/wrangler.toml   # optional supervisor

# 4. Deploy
npx wrangler deploy --config apps/worker/wrangler.toml
```

Start from `apps/worker/wrangler.toml.example` (copy to `apps/worker/wrangler.toml`, which is gitignored). Key variables:

| Variable | Purpose |
| :--- | :--- |
| `RELAY_STORAGE_URL` | Private artifact relay endpoint (optional; R2 bucket also supported) |
| `PAYMENT_MODE` | `testnet_sim` (default) / `testnet_rpc` / `disabled_live` / `mainnet_live` |
| `ALLOWED_PROXY_HOSTS` | Comma-separated trusted edge-proxy hostnames (only when fronting with your own proxy) |
| `POLICY_REGION` | Moderation/territory policy region (e.g. `sg_strict`) |

## Activating Google One-Click Sign-In (Secrets Only)

Once OAuth 2.0 Web Client credentials are created in Google Cloud Console:

```bash
npx wrangler secret put GOOGLE_CLIENT_ID     --config apps/worker/wrangler.toml
npx wrangler secret put GOOGLE_CLIENT_SECRET --config apps/worker/wrangler.toml
```

No code change or redeploy is required; `/api/health` immediately switches `googleOAuthConfigured` to `true`.

## Configuring the Payment Recipient (no wallet in the repo)

The template ships with **no owner wallet**. After first deploy, set the receiving address at runtime (persisted to D1):

```bash
curl -X POST https://<your-worker>/api/admin/payments/config \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"recipientAddress":"0xYourReceivingAddress"}'
```

Until then, mainnet orders return `503 UNSAFE_RECIPIENT` and the testnet simulator keeps working.

## GPU Worker & Supervisor (workstation)

Deploy `apps/gpu-worker/` to your GPU workstation (e.g. `~/AI/services/meshforge-worker/`) with `worker.env` / `supervisor.env` (`chmod 600`), then enable the least-privilege supervisor:

```bash
systemctl --user status meshforge-supervisor.service
journalctl --user -u meshforge-supervisor.service -n 50 --no-pager
systemctl --user restart meshforge-supervisor.service
```

The supervisor only manages the worker child process (SIGUSR1 graceful drain) and never touches other AI services on the same machine.

## Private Relay & Moderator (optional VPS)

`services/relay/server.mjs` (Node, Bearer-auth, 24h TTL cleanup) and `services/moderator/` (FastAPI + local NSFW/CLIP models on `127.0.0.1:8796`) run as systemd services on your VPS or the same workstation. Configuration is env-only:

```
RELAY_STORAGE_SECRET=...   # Bearer token shared with the Worker
MODERATOR_SECRET=...       # Bearer token shared with the relay
STORAGE_ROOT=/var/lib/meshforge-relay
MODERATOR_URL=http://127.0.0.1:8796
```

## Rollback

```bash
npx wrangler deployments list --config apps/worker/wrangler.toml
npx wrangler rollback <previous-version-id> --config apps/worker/wrangler.toml
```