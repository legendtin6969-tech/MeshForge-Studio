import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadEnvFile } from '../../../packages/core/src/config.mjs';
import { extractGlbBaseColorImages, parseGlbStats } from '../../../packages/core/src/glb-utils.mjs';
import { HunyuanGradioAdapter } from './adapters/hunyuan-gradio.mjs';
import { Trellis2Adapter } from './adapters/trellis2.mjs';
import { MockAdapter } from './adapters/mock.mjs';

const execFileAsync = promisify(execFile);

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
 * Checks whether another local GPU workload (e.g., ComfyUI / external task) is actively using the GPU.
 * Never interrupts or competes with already-running GPU tasks.
 */
async function checkExternalGpuBusy(gpuStats, comfyQueueUrl) {
  if (comfyQueueUrl) {
    try {
      const r = await fetch(comfyQueueUrl, { signal: AbortSignal.timeout(1500) });
      if (r.ok) {
        const q = await r.json();
        const running = Array.isArray(q?.queue_running) ? q.queue_running.length : 0;
        const pending = Array.isArray(q?.queue_pending) ? q.queue_pending.length : 0;
        if (running > 0 || pending > 0) {
          return { busy: true, reason: `comfyui_active(running=${running},pending=${pending})` };
        }
      }
    } catch {
      // ComfyUI offline or unreachable — do not block MeshForge
    }
  }
  if (gpuStats) {
    if (gpuStats.utilPct >= 20) {
      return { busy: true, reason: `gpu_util_${gpuStats.utilPct}pct` };
    }
    if (gpuStats.memFreeMiB > 0 && gpuStats.memFreeMiB < 20000) {
      return { busy: true, reason: `low_vram_${gpuStats.memFreeMiB}MiB` };
    }
  }
  return { busy: false, reason: null };
}

export function createAdapter(name, options = {}) {
  switch ((name || 'hunyuan_gradio').toLowerCase()) {
    case 'hunyuan_gradio':
    case 'hunyuan':
      return new HunyuanGradioAdapter(options);
    case 'trellis2':
    case 'trellis2_mit':
      return new Trellis2Adapter(options);
    case 'mock':
    case 'mock_test':
      return new MockAdapter(options);
    default:
      throw new Error(`Unknown MODEL_ADAPTER: ${name}`);
  }
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const outer = init.signal;
  const timer = setTimeout(() => controller.abort(new Error(`Request timeout (${timeoutMs}ms)`)), timeoutMs);
  const onAbort = () => controller.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) {
      clearTimeout(timer);
      throw outer.reason || new DOMException('Aborted', 'AbortError');
    }
    outer.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', onAbort);
  }
}

/**
 * Outbound-polling GPU worker daemon.
 * - Strict concurrency = 1.
 * - Yields automatically to active ComfyUI / external GPU workloads.
 * - Streams GLB artifacts separately (`PUT /api/worker/jobs/:id/artifact?kind=preview|full`) to stay well under Worker RAM limits.
 * - Supports graceful drain via SIGUSR1 or remote `desiredState === 'stopped'`:
 *     * NEVER claims new queued jobs while draining.
 *     * Waits for the currently active in-flight job to finish, then exits 0 cleanly.
 * - Automatically reconnects after transient network disconnects.
 */
export function startGpuWorker(options = {}) {
  const controlPlaneUrl = (
    options.controlPlaneUrl ||
    process.env.CONTROL_PLANE_URL ||
    'http://127.0.0.1:8788'
  ).replace(/\/+$/, '');
  const workerSecret =
    options.workerSecret || process.env.WORKER_SECRET || 'dev-worker-secret-change-in-production-32chars';
  const moderationUrl = (options.moderationUrl ?? process.env.MODERATION_URL ?? '').replace(/\/+$/, '');
  const moderationSecret = options.moderationSecret ?? process.env.MODERATION_SECRET ?? '';
  const policyRegion = options.policyRegion ?? process.env.POLICY_REGION ?? 'sg_strict';
  const comfyQueueUrl =
    options.comfyQueueUrl !== undefined
      ? options.comfyQueueUrl
      : process.env.COMFY_QUEUE_URL || 'http://127.0.0.1:8191/queue';
  const workerId = options.workerId || process.env.WORKER_ID || 'gpu-worker-01';
  const pollIntervalMs = Number(options.pollIntervalMs ?? process.env.WORKER_POLL_INTERVAL_MS ?? 2500);
  const heartbeatIntervalMs = Number(options.heartbeatIntervalMs ?? process.env.WORKER_HEARTBEAT_INTERVAL_MS ?? 5000);
  const adapter = options.adapter || createAdapter(options.modelAdapter || process.env.MODEL_ADAPTER || 'hunyuan_gradio');
  const useStreamingUpload = options.streamingUpload !== false;
  const onDrained = options.onDrained || null;
  const logger = options.logger || console;

  const authHeaders = {
    Authorization: `Bearer ${workerSecret}`,
  };

  let stopped = false;
  let draining = false;
  let jobRunning = false;
  let currentTimer = null;
  let activeController = null;
  let consecutiveErrors = 0;

  function finishDrain() {
    if (stopped) return;
    stopped = true;
    if (currentTimer) clearTimeout(currentTimer);
    logger.log?.('[worker] Drain complete — no in-flight job remaining. Exiting cleanly.');
    onDrained?.();
  }

  async function uploadArtifactStreaming(jobId, kind, buffer) {
    const res = await fetchWithTimeout(
      `${controlPlaneUrl}/api/worker/jobs/${jobId}/artifact?kind=${encodeURIComponent(kind)}`,
      {
        method: 'PUT',
        headers: {
          ...authHeaders,
          'Content-Type': 'model/gltf-binary',
          'Content-Length': String(buffer.length),
        },
        body: buffer,
      },
      120000,
    );
    if (res.status === 404) {
      return { unsupported: true };
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Artifact upload (${kind}) failed: HTTP ${res.status} ${txt.slice(0, 200)}`);
    }
    return { ok: true, unsupported: false };
  }

  async function runOneCycle() {
    if (stopped) return;
    // Never claim new jobs while draining
    if (draining && !jobRunning) {
      finishDrain();
      return;
    }

    try {
      const gpuStats = await readGpuStats();
      const ext = await checkExternalGpuBusy(gpuStats, comfyQueueUrl);
      if (ext.busy) {
        logger.log?.(`[worker] Yielding GPU (${ext.reason}) — skipping claim.`);
        const res = await fetchWithTimeout(`${controlPlaneUrl}/api/worker/claim`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workerId,
            modelAdapter: adapter.name,
            gpuStats,
            pid: process.pid,
            skipClaim: true,
            status: draining ? 'draining' : 'yielding_gpu',
          }),
        }).catch(() => null);
        if (res?.ok) {
          const data = await res.json().catch(() => ({}));
          if (data.desiredState === 'stopped') {
            draining = true;
            finishDrain();
            return;
          }
        }
        scheduleNext(Math.max(pollIntervalMs, 4000));
        return;
      }

      const claimRes = await fetchWithTimeout(`${controlPlaneUrl}/api/worker/claim`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId,
          modelAdapter: adapter.name,
          gpuStats,
          pid: process.pid,
          skipClaim: draining,
          status: draining ? 'draining' : 'idle',
        }),
      });
      if (!claimRes.ok) {
        consecutiveErrors += 1;
        logger.warn?.(`[worker] claim failed: HTTP ${claimRes.status}`);
        scheduleNext(Math.min(15000, pollIntervalMs * Math.min(6, consecutiveErrors + 1)));
        return;
      }
      consecutiveErrors = 0;

      const claimJson = await claimRes.json();
      if (claimJson.desiredState === 'stopped') {
        draining = true;
      }
      const { job } = claimJson;
      if (!job) {
        if (draining) {
          finishDrain();
          return;
        }
        scheduleNext(pollIntervalMs);
        return;
      }

      jobRunning = true;
      logger.log?.(`[worker] Claimed ${job.id} (tier=${job.qualityTier || 'fast'}, ext=${job.inputExt}, adapter=${adapter.name})`);
      activeController = new AbortController();

      let cancelled = false;
      const hbTimer = setInterval(async () => {
        try {
          const hbGpu = await readGpuStats();
          const hbRes = await fetchWithTimeout(`${controlPlaneUrl}/api/worker/jobs/${job.id}/heartbeat`, {
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              workerId,
              modelAdapter: adapter.name,
              gpuStats: hbGpu,
              pid: process.pid,
              status: draining ? 'draining' : 'busy',
            }),
          });
          if (hbRes.ok) {
            const hb = await hbRes.json();
            if (hb.desiredState === 'stopped' && !draining) {
              draining = true;
              logger.log?.('[worker] Remote stop requested — will finish current in-flight job then exit.');
            }
            if (hb.cancelled) {
              cancelled = true;
              logger.log?.(`[worker] Job ${job.id} cancelled remotely — aborting.`);
              activeController?.abort();
            }
          }
        } catch {
          // Transient heartbeat error ignored; reconnects automatically
        }
      }, heartbeatIntervalMs);

      try {
        const inputRes = await fetchWithTimeout(
          `${controlPlaneUrl}/api/worker/jobs/${job.id}/input`,
          { headers: authHeaders, signal: activeController.signal },
          60000,
        );
        if (!inputRes.ok) throw new Error(`Failed to fetch job input: HTTP ${inputRes.status}`);
        const inputBuffer = Buffer.from(await inputRes.arrayBuffer());

        const qp = job.qualityParams || {};
        const result = await adapter.generate({
          inputBuffer,
          inputExt: job.inputExt || 'png',
          removeBg: Boolean(job.removeBg),
          steps: qp.steps,
          guidanceScale: qp.guidanceScale,
          octreeResolution: qp.octreeResolution,
          numChunks: qp.numChunks,
          targetFaceNum: qp.targetFaceNum,
          maxNumView: qp.maxNumView,
          mvResolution: qp.mvResolution,
          textureSize: qp.textureSize,
          jpegQuality: qp.jpegQuality,
          seed: qp.seed,
          randomizeSeed: qp.randomizeSeed,
          signal: activeController.signal,
          onProgress: (msg) => logger.log?.(`[worker][${job.id}] ${msg}`),
        });

        if (cancelled) {
          logger.log?.(`[worker] Discarding output for cancelled job ${job.id}`);
          return;
        }

        if (moderationUrl) {
          const textures = extractGlbBaseColorImages(result.fullBuffer);
          if (textures.length === 0) {
            logger.warn?.(`[worker][${job.id}] No baseColor texture found in GLB; skipping texture scan.`);
          }
          for (const tex of textures) {
            const mHeaders = {
              'Content-Type': 'application/octet-stream',
              'X-Moderation-Stage': 'output',
              'X-Policy-Region': policyRegion,
              Connection: 'close',
            };
            if (moderationSecret) mHeaders.Authorization = `Bearer ${moderationSecret}`;
            let mRes = null;
            let mData = null;
            let lastErr = null;
            for (let attempt = 1; attempt <= 2; attempt++) {
              try {
                mRes = await fetchWithTimeout(
                  `${moderationUrl}/moderate`,
                  { method: 'POST', headers: mHeaders, body: tex.buffer },
                  60000,
                );
                mData = await mRes.json().catch(() => null);
                lastErr = null;
                break;
              } catch (e) {
                lastErr = e;
                logger.warn?.(`[worker][${job.id}] Output moderation attempt ${attempt} error: ${e?.message || e}`);
                if (attempt < 2) await new Promise((r) => setTimeout(r, 1500));
              }
            }
            if (lastErr) {
              throw Object.assign(
                new Error('Output safety check unavailable. Generated asset discarded and quota refunded.'),
                { errorCode: 'OUTPUT_MODERATION_UNAVAILABLE' },
              );
            }
            if (!mData || !mRes.ok || mData.decision !== 'allow') {
              throw Object.assign(
                new Error(
                  mData?.message || 'Generated texture blocked by safety policy. Asset discarded and quota refunded.',
                ),
                { errorCode: 'OUTPUT_MODERATION_BLOCKED' },
              );
            }
          }
        }

        const fullStats = result.metadata?.fullStats || parseGlbStats(result.fullBuffer);
        const meshStats = {
          vertices: fullStats.vertices,
          triangles: fullStats.triangles,
          meshes: fullStats.meshes,
          materials: fullStats.materials,
          textures: fullStats.textures,
          hasPbrTextures: fullStats.hasPbrTextures,
          pbrMaps: fullStats.pbrMaps,
          previewBytes: result.previewBuffer.length,
          fullBytes: result.fullBuffer.length,
        };

        let streamed = false;
        if (useStreamingUpload) {
          const prevUp = await uploadArtifactStreaming(job.id, 'preview', result.previewBuffer);
          if (!prevUp.unsupported) {
            await uploadArtifactStreaming(job.id, 'full', result.fullBuffer);
            streamed = true;
          }
        }

        let completeRes;
        if (streamed) {
          completeRes = await fetchWithTimeout(
            `${controlPlaneUrl}/api/worker/jobs/${job.id}/complete`,
            {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                workerId,
                modelAdapter: adapter.name,
                previewSize: result.previewBuffer.length,
                fullSize: result.fullBuffer.length,
                meshStats,
              }),
            },
            30000,
          );
        } else {
          const form = new FormData();
          form.append('workerId', workerId);
          form.append('modelAdapter', adapter.name);
          form.append('meshStatsJson', JSON.stringify(meshStats));
          form.append('previewGlb', new Blob([result.previewBuffer], { type: 'model/gltf-binary' }), 'preview.glb');
          form.append('fullGlb', new Blob([result.fullBuffer], { type: 'model/gltf-binary' }), 'full.glb');
          completeRes = await fetchWithTimeout(
            `${controlPlaneUrl}/api/worker/jobs/${job.id}/complete`,
            { method: 'POST', headers: authHeaders, body: form },
            120000,
          );
        }

        if (!completeRes.ok) {
          const text = await completeRes.text().catch(() => '');
          logger.warn?.(`[worker] complete failed for ${job.id}: HTTP ${completeRes.status} ${text}`);
        } else {
          logger.log?.(
            `[worker] Completed ${job.id} (streamed=${streamed}, preview=${result.previewBuffer.length}B, full=${result.fullBuffer.length}B, tris=${meshStats.triangles})`,
          );
        }
      } catch (err) {
        if (cancelled || err?.name === 'AbortError') {
          logger.log?.(`[worker] Job ${job.id} aborted.`);
        } else {
          logger.error?.(`[worker] Job ${job.id} failed:`, err.message);
          try {
            await fetchWithTimeout(`${controlPlaneUrl}/api/worker/jobs/${job.id}/fail`, {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                workerId,
                errorCode: err.errorCode || 'GENERATION_FAILED',
                errorMessage: err.message || '3D generation failed.',
              }),
            });
          } catch {
            // Timeout sweeper acts as safety net
          }
        }
      } finally {
        clearInterval(hbTimer);
        activeController = null;
        jobRunning = false;
      }

      if (draining) {
        finishDrain();
        return;
      }
      scheduleNext(200);
    } catch (err) {
      if (!stopped) {
        consecutiveErrors += 1;
        const backoff = Math.min(15000, Math.max(pollIntervalMs, 3000) * Math.min(5, consecutiveErrors));
        logger.warn?.(`[worker] Poll error (${err.message}). Retrying in ${backoff}ms...`);
        scheduleNext(backoff);
      }
    }
  }

  function scheduleNext(ms) {
    if (stopped) return;
    currentTimer = setTimeout(runOneCycle, ms);
  }

  scheduleNext(100);

  return {
    workerId,
    adapterName: adapter.name,
    isRunningJob: () => jobRunning,
    isDraining: () => draining,
    drain() {
      if (draining) return;
      draining = true;
      logger.log?.('[worker] Graceful drain requested — finishing in-flight job only, claiming zero new jobs.');
      if (!jobRunning) {
        finishDrain();
      }
    },
    stop() {
      stopped = true;
      if (currentTimer) clearTimeout(currentTimer);
      activeController?.abort();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnvFile();
  const handle = startGpuWorker({
    onDrained: () => process.exit(0),
  });
  console.log(`[MeshForge GPU Worker] Started pid=${process.pid} id=${handle.workerId} adapter=${handle.adapterName}`);

  // SIGUSR1: Graceful drain (finish active in-flight job only, then exit 0)
  process.on('SIGUSR1', () => {
    handle.drain();
  });

  // First SIGTERM/SIGINT drains safely if a job is running; second forces exit.
  let sigCount = 0;
  const shutdown = () => {
    sigCount += 1;
    if (sigCount === 1 && handle.isRunningJob()) {
      console.log('\n[MeshForge GPU Worker] Job in progress — entering graceful drain (send signal again to force abort).');
      handle.drain();
      return;
    }
    console.log('\n[MeshForge GPU Worker] Stopping...');
    handle.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
