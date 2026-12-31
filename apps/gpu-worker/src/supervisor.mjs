import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

function parseEnvFile(filePath) {
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) return out;
  for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

async function readGpuStats() {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.used,memory.free,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
      { timeout: 2500 },
    );
    const line = stdout.trim().split('\n')[0];
    if (!line) return null;
    const [name, memUsed, memFree, util, temp] = line.split(',').map((s) => s.trim());
    return {
      name,
      memUsedMiB: Number(memUsed) || 0,
      memFreeMiB: Number(memFree) || 0,
      utilPct: Number(util) || 0,
      tempC: Number(temp) || 0,
    };
  } catch {
    return null;
  }
}

/**
 * Outbound least-privilege GPU Worker Supervisor.
 * - Zero inbound ports, zero SSH, zero port 8195 exposure.
 * - Authenticates strictly with WORKER_CONTROL_SECRET against POST /api/worker/control/heartbeat.
 * - Manages ONLY this site's MeshForge worker child process (`apps/gpu-worker/src/index.mjs`).
 * - NEVER stops/restarts the host workstation or any other AI service.
 * - On remote `stop`, sends SIGUSR1 so any in-flight job finishes safely before exit.
 * - Automatically reconnects after network disconnects with bounded exponential backoff.
 */
export function startSupervisor(options = {}) {
  const controlPlaneUrl = (
    options.controlPlaneUrl ||
    process.env.CONTROL_PLANE_URL ||
    'http://127.0.0.1:8788'
  ).replace(/\/+$/, '');
  const controlSecret = options.controlSecret || process.env.WORKER_CONTROL_SECRET || '';
  if (!controlSecret) {
    throw new Error('WORKER_CONTROL_SECRET is required for supervisor');
  }
  const workerId = options.workerId || process.env.WORKER_ID || 'gpu-worker-01';
  const workerScript = path.resolve(
    options.workerScript || process.env.WORKER_SCRIPT || 'apps/gpu-worker/src/index.mjs',
  );
  const workerEnvFile = options.workerEnvFile || process.env.WORKER_ENV_FILE || '';
  const workerExtraEnv = options.workerEnv || {};
  const pollIntervalMs = Number(options.pollIntervalMs ?? process.env.SUPERVISOR_POLL_MS ?? 5000);
  const logger = options.logger || console;

  let stopped = false;
  let child = null;
  let draining = false;
  let lastError = null;
  let desiredState = 'running';
  let timer = null;
  let reconnectErrors = 0;
  let lastSpawnAt = 0;
  let crashCount = 0;

  function currentState() {
    if (!child) return 'stopped';
    if (draining) return 'draining';
    return 'running';
  }

  function spawnChild() {
    if (child || stopped) return;
    const now = Date.now();
    if (crashCount > 0 && now - lastSpawnAt < Math.min(30000, crashCount * 5000)) {
      return;
    }
    const fileEnv = parseEnvFile(workerEnvFile);
    const mergedEnv = {
      ...process.env,
      ...fileEnv,
      ...workerExtraEnv,
      CONTROL_PLANE_URL: controlPlaneUrl,
      WORKER_ID: workerId,
    };
    // Keep least privilege: do NOT pass WORKER_CONTROL_SECRET down to the worker child
    delete mergedEnv.WORKER_CONTROL_SECRET;

    logger.log?.(`[supervisor] Spawning MeshForge worker: ${workerScript}`);
    lastSpawnAt = now;
    draining = false;
    lastError = null;

    const proc = spawn(process.execPath, [workerScript], {
      env: mergedEnv,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    child = proc;

    proc.on('exit', (code, signal) => {
      logger.log?.(`[supervisor] Worker pid=${proc.pid} exited (code=${code}, signal=${signal})`);
      if (child === proc) {
        child = null;
      }
      if (draining || desiredState === 'stopped') {
        draining = false;
        crashCount = 0;
      } else if (code !== 0) {
        crashCount += 1;
        lastError = `worker_exit_${code ?? signal ?? 'unknown'}`;
      } else {
        crashCount = 0;
      }
    });

    proc.on('error', (err) => {
      lastError = err.message;
      logger.error?.(`[supervisor] Failed to spawn worker: ${err.message}`);
      if (child === proc) child = null;
    });
  }

  function requestGracefulDrain() {
    if (!child || draining) return;
    draining = true;
    logger.log?.(`[supervisor] Requesting graceful drain (SIGUSR1) for worker pid=${child.pid}...`);
    try {
      child.kill('SIGUSR1');
    } catch (err) {
      lastError = err.message;
    }
  }

  async function tick() {
    if (stopped) return;
    let nextDelay = pollIntervalMs;
    try {
      const gpuStats = await readGpuStats();
      const res = await fetch(`${controlPlaneUrl}/api/worker/control/heartbeat`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${controlSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workerId,
          supervisorState: currentState(),
          workerPid: child?.pid || null,
          lastError,
          gpuStats,
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!res.ok) {
        reconnectErrors += 1;
        lastError = `control_http_${res.status}`;
        logger.warn?.(`[supervisor] heartbeat HTTP ${res.status}`);
        nextDelay = Math.min(15000, pollIntervalMs * Math.min(3, reconnectErrors));
      } else {
        reconnectErrors = 0;
        if (lastError?.startsWith('control_')) lastError = null;
        const data = await res.json().catch(() => ({}));
        if (data.desiredState === 'stopped' || data.desiredState === 'running') {
          desiredState = data.desiredState;
        }
        if (typeof data.pollIntervalMs === 'number' && data.pollIntervalMs >= 1000) {
          nextDelay = Math.min(30000, data.pollIntervalMs);
        }

        if (desiredState === 'running') {
          if (!child) {
            spawnChild();
          }
        } else if (desiredState === 'stopped') {
          if (child && !draining) {
            requestGracefulDrain();
          }
        }
      }
    } catch (err) {
      reconnectErrors += 1;
      lastError = `control_net_${err.name || 'err'}`;
      nextDelay = Math.min(15000, pollIntervalMs * Math.min(3, reconnectErrors));
      logger.warn?.(`[supervisor] heartbeat network error (${err.message}); retrying in ${nextDelay}ms`);
    }

    if (!stopped) {
      timer = setTimeout(tick, nextDelay);
    }
  }

  timer = setTimeout(tick, 100);

  return {
    getState: () => ({
      supervisorState: currentState(),
      desiredState,
      workerPid: child?.pid || null,
      lastError,
    }),
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (child) {
        requestGracefulDrain();
      }
    },
    forceStopChild() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (child) {
        child.kill('SIGTERM');
        child = null;
      }
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const supEnvPath = process.env.SUPERVISOR_ENV_FILE;
  if (supEnvPath && fs.existsSync(supEnvPath)) {
    const parsed = parseEnvFile(supEnvPath);
    for (const [k, v] of Object.entries(parsed)) {
      if (!process.env[k]) process.env[k] = v;
    }
  }
  const sup = startSupervisor();
  console.log(`[MeshForge Supervisor] Started pid=${process.pid}`);
  process.on('SIGINT', () => {
    sup.stop();
    setTimeout(() => process.exit(0), 1500);
  });
  process.on('SIGTERM', () => {
    sup.stop();
    setTimeout(() => process.exit(0), 1500);
  });
}
