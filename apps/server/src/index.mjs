import { getConfig, loadEnvFile } from '../../../packages/core/src/config.mjs';
import { createControlPlaneApp } from './app.mjs';

loadEnvFile();
const config = getConfig();
const app = createControlPlaneApp(config);

const info = await app.listen();
console.log(`[MeshForge Server] Listening at ${info.url}`);
console.log(`[MeshForge Server] Free quota: ${config.freeQuotaInitial} | Payment mode: ${config.paymentMode} (testnet only)`);
console.log(`[MeshForge Server] Storage dir: ${config.storageDir}`);

const shutdown = async () => {
  console.log('\n[MeshForge Server] Shutting down...');
  await app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
