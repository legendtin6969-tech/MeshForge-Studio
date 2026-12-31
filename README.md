# MeshForge Studio — archived source edition

MeshForge Studio is an experimental image-to-3D web studio with a React/TypeScript/Three.js frontend, Node control plane, outbound GPU adapter interfaces, optional Cloudflare Worker and private relay. The previous hosted service is retired. This is provided as source code for study and local development, not a live service or a production-readiness guarantee.

## Offline demo

Use Node.js 22+ and pnpm. No GPU or paid account is required for the mock demo.

```sh
pnpm install --frozen-lockfile
pnpm demo:assets
pnpm build
pnpm typecheck:worker
pnpm test
cp .env.example .env
pnpm start:server
# separate terminal:
MODEL_ADAPTER=mock pnpm start:worker
```

Open `http://127.0.0.1:8788`. The mock adapter generates deterministic synthetic geometry; it is not AI inference. The sample input artwork and mesh are original procedural test fixtures. All original showcase output, weights, artwork with uncertain redistribution rights, deployment credentials, live data and repository history are intentionally omitted.

## Architecture

- `apps/web/`: React studio UI and viewer
- `apps/server/`: Node control plane and SQLite job metadata
- `apps/gpu-worker/`: outbound worker, mock adapter and independent model interfaces
- `apps/worker/`: optional Cloudflare Worker template and D1 migrations
- `services/`: optional moderation and artifact relay
- `packages/core/`: configuration, validation, payments and GLB utilities
- `tests/`: local security, quota and flow regression suites

Keep payment, OAuth, and public deployment integrations disabled unless you have independently reviewed the security, legal, and provider requirements; replace all development defaults before exposing any endpoint. No external AI model weights are bundled. Any model you obtain independently has its own license and restrictions; see [model licensing](docs/COMPLIANCE_AND_LICENSING.md).

## License

Original source and procedural demo fixtures are MIT-licensed; see [LICENSE](LICENSE). Third-party dependencies retain their own licenses. No license is granted for assets or models omitted from this repository.
