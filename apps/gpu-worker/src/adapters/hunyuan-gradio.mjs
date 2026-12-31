import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ModelAdapter } from './base.mjs';
import { parseGlbStats, stripGlbToClayPreview } from '../../../../packages/core/src/glb-utils.mjs';

const execFileAsync = promisify(execFile);

function isUnreachError(err) {
  const code = err?.cause?.code || err?.code || '';
  return code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || /EHOSTUNREACH|ENETUNREACH/.test(String(err?.message));
}

function extractFileTarget(item) {
  if (!item) return null;
  if (typeof item === 'string') return { path: item, url: null };
  if (typeof item === 'object') {
    if (item.url || item.path) return { path: item.path || null, url: item.url || null };
    if (item.value) return extractFileTarget(item.value);
  }
  return null;
}

function parseQueueSse(sseText, targetEventId) {
  let completed = null;
  let errorMsg = null;
  for (const rawLine of sseText.split(/\r?\n/)) {
    if (!rawLine.startsWith('data:')) continue;
    const jsonStr = rawLine.slice(5).trim();
    if (!jsonStr) continue;
    let msg;
    try {
      msg = JSON.parse(jsonStr);
    } catch {
      continue;
    }
    if (targetEventId && msg.event_id && msg.event_id !== targetEventId) continue;
    if (msg.msg === 'process_completed') {
      if (msg.success === false) {
        errorMsg = msg.output?.error || JSON.stringify(msg.output || msg).slice(0, 260);
      } else {
        completed = msg.output?.data;
      }
      break;
    }
    if (msg.msg === 'queue_full') {
      errorMsg = 'Gradio server queue is full';
      break;
    }
  }
  return { completed, errorMsg };
}

/**
 * Adapter for Tencent Hunyuan3D-2.1 running behind Gradio 5.33.0 (/generation_all).
 * FOR LOCAL VALIDATION ONLY — check territory/license rules before global commercial use.
 *
 * Transport: Uses native `fetch` by default (ideal on Ubuntu 170HX localhost), with automatic
 * fallback to `/usr/bin/curl` on macOS when Local Network Privacy blocks Node sockets (EHOSTUNREACH).
 */
export class HunyuanGradioAdapter extends ModelAdapter {
  constructor(options = {}) {
    super('hunyuan_gradio');
    this.baseUrl = (options.baseUrl || process.env.HUNYUAN_GRADIO_URL || 'http://127.0.0.1:8195').replace(
      /\/+$/,
      '',
    );
    this.transportMode = (options.transport || process.env.GRADIO_TRANSPORT || 'auto').toLowerCase();
    this.resolvedTransport = this.transportMode === 'curl' ? 'curl' : 'fetch';
    this.steps = Number(options.steps ?? process.env.HUNYUAN_STEPS ?? 30);
    this.guidanceScale = Number(options.guidanceScale ?? process.env.HUNYUAN_GUIDANCE_SCALE ?? 5);
    this.octreeResolution = Number(options.octreeResolution ?? process.env.HUNYUAN_OCTREE_RES ?? 256);
    this.numChunks = Number(options.numChunks ?? process.env.HUNYUAN_NUM_CHUNKS ?? 8000);
    this.defaultRemoveBg =
      options.removeBg ?? (process.env.HUNYUAN_REMOVE_BG ? process.env.HUNYUAN_REMOVE_BG !== 'false' : true);
    this.timeoutSec = Number(options.timeoutSec ?? process.env.JOB_TIMEOUT_SECONDS ?? 420);
  }

  async _curlExec(args, { maxBuffer = 200 * 1024 * 1024, signal } = {}) {
    const { stdout } = await execFileAsync('/usr/bin/curl', args, {
      encoding: 'buffer',
      maxBuffer,
      signal,
    });
    return stdout;
  }

  async _uploadImage(filePath, mimeType, signal) {
    const url = `${this.baseUrl}/gradio_api/upload`;

    const tryFetch = async () => {
      const buf = fs.readFileSync(filePath);
      const fd = new FormData();
      fd.append('files', new Blob([buf], { type: mimeType }), path.basename(filePath));
      const res = await fetch(url, { method: 'POST', body: fd, signal });
      if (!res.ok) throw new Error(`Gradio upload failed: HTTP ${res.status}`);
      return res.json();
    };

    const tryCurl = async () => {
      const out = await this._curlExec(
        ['-sS', '--fail-with-body', '--max-time', '60', '-X', 'POST', '-F', `files=@${filePath}`, url],
        { signal },
      );
      return JSON.parse(out.toString('utf8'));
    };

    if (this.resolvedTransport === 'curl') return tryCurl();
    try {
      return await tryFetch();
    } catch (err) {
      if (this.transportMode === 'auto' && isUnreachError(err)) {
        this.resolvedTransport = 'curl';
        return tryCurl();
      }
      throw err;
    }
  }

  async _postJson(url, payload, signal) {
    const tryFetch = async () => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      });
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error(`Gradio call failed: HTTP ${res.status} ${t.slice(0, 200)}`);
      }
      return res.json();
    };

    const tryCurl = async () => {
      const out = await this._curlExec(
        [
          '-sS',
          '--fail-with-body',
          '--max-time',
          '60',
          '-X',
          'POST',
          '-H',
          'Content-Type: application/json',
          '--data-binary',
          JSON.stringify(payload),
          url,
        ],
        { signal },
      );
      return JSON.parse(out.toString('utf8'));
    };

    if (this.resolvedTransport === 'curl') return tryCurl();
    try {
      return await tryFetch();
    } catch (err) {
      if (this.transportMode === 'auto' && isUnreachError(err)) {
        this.resolvedTransport = 'curl';
        return tryCurl();
      }
      throw err;
    }
  }

  async _getJson(url, signal) {
    const tryFetch = async () => {
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error(`Gradio GET failed: HTTP ${res.status}`);
      return res.json();
    };
    const tryCurl = async () => {
      const out = await this._curlExec(['-sS', '--fail-with-body', '--max-time', '20', url], { signal });
      return JSON.parse(out.toString('utf8'));
    };
    if (this.resolvedTransport === 'curl') return tryCurl();
    try {
      return await tryFetch();
    } catch (err) {
      if (this.transportMode === 'auto' && isUnreachError(err)) {
        this.resolvedTransport = 'curl';
        return tryCurl();
      }
      throw err;
    }
  }

  async _resolveGenerationAllFnIndex(signal) {
    if (this._fnIndex != null) return { fnIndex: this._fnIndex, hasLeadingState: this._hasLeadingState };
    const cfg = await this._getJson(`${this.baseUrl}/config`, signal);
    const dep = (cfg.dependencies || []).find((d) => d.api_name === 'generation_all');
    if (!dep) throw new Error('Gradio /config missing generation_all dependency');
    const firstInputComp = (cfg.components || []).find((c) => c.id === dep.inputs?.[0]);
    this._fnIndex = dep.id;
    this._hasLeadingState = firstInputComp?.type === 'state';
    return { fnIndex: this._fnIndex, hasLeadingState: this._hasLeadingState };
  }

  async _readQueueComplete(sessionHash, eventId, signal) {
    const url = `${this.baseUrl}/gradio_api/queue/data?session_hash=${encodeURIComponent(sessionHash)}`;
    const tryFetch = async () => {
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error(`Gradio queue SSE failed: HTTP ${res.status}`);
      const reader = res.body?.getReader();
      if (!reader) return res.text();
      const decoder = new TextDecoder();
      let acc = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        const parsed = parseQueueSse(acc, eventId);
        if (parsed.completed || parsed.errorMsg) {
          reader.cancel().catch(() => {});
          return acc;
        }
      }
      return acc;
    };

    const tryCurl = async () => {
      const out = await this._curlExec(
        ['-sS', '-N', '--fail-with-body', '--max-time', String(this.timeoutSec), url],
        { signal },
      );
      return out.toString('utf8');
    };

    const sseText = this.resolvedTransport === 'curl' ? await tryCurl() : await tryFetch();
    const { completed, errorMsg } = parseQueueSse(sseText, eventId);
    if (errorMsg) throw new Error(`Gradio generation error: ${errorMsg}`);
    if (!completed) throw new Error('Gradio queue stream ended without process_completed event');
    return completed;
  }

  async _downloadFile(fileObj, signal) {
    const target = extractFileTarget(fileObj);
    if (!target || (!target.url && !target.path)) {
      throw new Error(`Invalid Gradio file output object: ${JSON.stringify(fileObj).slice(0, 240)}`);
    }
    const fileUrl =
      target.url && target.url.startsWith('http')
        ? target.url
        : `${this.baseUrl}/gradio_api/file=${target.path}`;

    if (this.resolvedTransport === 'curl') {
      return this._curlExec(['-sS', '--fail', '--max-time', '180', fileUrl], { signal });
    }
    const res = await fetch(fileUrl, { signal });
    if (!res.ok) throw new Error(`Failed to download Gradio output: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async _uploadTiered(params, filePath, mimeType, signal) {
    const url = `${this.baseUrl}/meshforge/generate_tiered`;

    const tryFetch = async () => {
      const buf = fs.readFileSync(filePath);
      const fd = new FormData();
      fd.append('image', new Blob([buf], { type: mimeType }), path.basename(filePath));
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null) fd.append(k, String(v));
      }
      const res = await fetch(url, { method: 'POST', body: fd, signal });
      if (res.status === 404) return { notFound: true };
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error(`Tiered generation failed: HTTP ${res.status} ${t.slice(0, 260)}`);
      }
      return { data: await res.json() };
    };

    const tryCurl = async () => {
      const args = ['-sS', '-w', '\n%{http_code}', '--max-time', String(this.timeoutSec), '-H', 'Connection: close', '-X', 'POST', '-F', `image=@${filePath}`];
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null) args.push('-F', `${k}=${v}`);
      }
      args.push(url);
      const out = await this._curlExec(args, { signal });
      const txt = out.toString('utf8');
      const nl = txt.lastIndexOf('\n');
      const status = Number(txt.slice(nl + 1).trim());
      const bodyStr = txt.slice(0, nl);
      if (status === 404) return { notFound: true };
      if (status < 200 || status >= 300) {
        throw new Error(`Tiered generation failed: HTTP ${status} ${bodyStr.slice(0, 260)}`);
      }
      return { data: JSON.parse(bodyStr) };
    };

    if (this.resolvedTransport === 'curl') return tryCurl();
    try {
      return await tryFetch();
    } catch (err) {
      if (this.transportMode === 'auto' && isUnreachError(err)) {
        this.resolvedTransport = 'curl';
        return tryCurl();
      }
      throw err;
    }
  }

  async generate({
    inputBuffer,
    inputExt = 'png',
    removeBg,
    steps,
    guidanceScale,
    octreeResolution,
    numChunks,
    targetFaceNum,
    maxNumView,
    mvResolution,
    textureSize,
    jpegQuality,
    seed,
    randomizeSeed,
    signal,
    onProgress,
  }) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshforge-hy-'));
    const inputPath = path.join(tmpDir, `input.${inputExt}`);
    const mimeType = inputExt === 'png' ? 'image/png' : inputExt === 'webp' ? 'image/webp' : 'image/jpeg';

    try {
      fs.writeFileSync(inputPath, inputBuffer);
      const t0 = Date.now();

      const useSteps = Number(steps ?? this.steps);
      const useGuidance = Number(guidanceScale ?? this.guidanceScale);
      const useOctree = Number(octreeResolution ?? this.octreeResolution);
      const useChunks = Number(numChunks ?? this.numChunks);
      const useSeed = Number(seed ?? 1234);
      const useRandomize = randomizeSeed !== undefined ? Boolean(randomizeSeed) : true;
      const useRemoveBg = removeBg ?? this.defaultRemoveBg;

      // Prefer true tiered endpoint (/meshforge/generate_tiered) when available
      if (targetFaceNum || textureSize || maxNumView || mvResolution) {
        onProgress?.(`Calling tiered GPU pipeline (faces=${targetFaceNum || 40000}, tex=${textureSize || 2048})...`);
        const tieredRes = await this._uploadTiered(
          {
            steps: useSteps,
            guidance_scale: useGuidance,
            octree_resolution: useOctree,
            num_chunks: useChunks,
            seed: useSeed,
            randomize_seed: useRandomize,
            remove_bg: useRemoveBg,
            target_face_num: targetFaceNum || 40000,
            max_num_view: maxNumView || 8,
            mv_resolution: mvResolution || 768,
            texture_size: textureSize || 2048,
            jpeg_quality: jpegQuality || 90,
          },
          inputPath,
          mimeType,
          signal,
        );
        if (!tieredRes.notFound && tieredRes.data?.fullUrl) {
          const tGen = Date.now();
          const fullUrl = `${this.baseUrl}${tieredRes.data.fullUrl}`;
          onProgress?.(`Downloading tiered PBR GLB (${tieredRes.data.faces} faces, ${tieredRes.data.textureSize}px)...`);
          const fullBuffer =
            this.resolvedTransport === 'curl'
              ? await this._curlExec(['-sS', '--fail', '--max-time', '180', fullUrl], { signal })
              : Buffer.from(await (await fetch(fullUrl, { signal })).arrayBuffer());
          const fullStats = parseGlbStats(fullBuffer);
          let previewBuffer = stripGlbToClayPreview(fullBuffer);
          const previewStats = parseGlbStats(previewBuffer);
          const tDone = Date.now();
          return {
            previewBuffer,
            fullBuffer,
            metadata: {
              transport: `${this.resolvedTransport}:tiered`,
              usedSeed: tieredRes.data.seed,
              remoteMeshStats: tieredRes.data,
              fullStats,
              previewStats,
              timingsMs: {
                upload: 0,
                inference: tGen - t0,
                downloadAndStrip: tDone - tGen,
                total: tDone - t0,
              },
            },
          };
        }
        onProgress?.('Tiered endpoint unavailable (404), falling back to /generation_all...');
      }

      onProgress?.('Uploading image to local GPU engine...');
      const uploaded = await this._uploadImage(inputPath, mimeType, signal);
      const remotePath = Array.isArray(uploaded) ? uploaded[0] : uploaded?.path;
      if (!remotePath) throw new Error('Gradio upload did not return a remote file path');
      const tUpload = Date.now();

      onProgress?.('Resolving /generation_all queue handler...');
      const { fnIndex, hasLeadingState } = await this._resolveGenerationAllFnIndex(signal);
      const imgData = {
        path: remotePath,
        url: `${this.baseUrl}/gradio_api/file=${remotePath}`,
        orig_name: path.basename(inputPath),
        size: inputBuffer.length,
        mime_type: mimeType,
        is_stream: false,
        meta: { _type: 'gradio.FileData' },
      };

      // Exact verified signature of Hunyuan3D-2.1 /generation_all:
      // [optional state, image, mv_front, mv_back, mv_left, mv_right, steps, guidance_scale, seed, octree_res, rembg, num_chunks, randomize_seed]
      const data = [
        ...(hasLeadingState ? [null] : []),
        imgData,
        null,
        null,
        null,
        null,
        useSteps,
        useGuidance,
        useSeed,
        useOctree,
        useRemoveBg,
        useChunks,
        useRandomize,
      ];
      const sessionHash = `mf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

      onProgress?.(`Joining Gradio queue (fn_index=${fnIndex}, hasState=${hasLeadingState})...`);
      const joinRes = await this._postJson(
        `${this.baseUrl}/gradio_api/queue/join`,
        { fn_index: fnIndex, session_hash: sessionHash, data },
        signal,
      );
      const eventId = joinRes?.event_id;
      if (!eventId) throw new Error('Gradio /queue/join did not return event_id');

      onProgress?.('Generating 3D geometry & PBR textures...');
      const outputs = await this._readQueueComplete(sessionHash, eventId, signal);
      const tGen = Date.now();

      if (!Array.isArray(outputs) || outputs.length < 2) {
        throw new Error(`Unexpected /generation_all output array length: ${outputs?.length}`);
      }

      const shapeTarget = extractFileTarget(outputs[0]);
      const texturedTarget = extractFileTarget(outputs[1]) || shapeTarget;
      const remoteMeshStats = outputs[3] || null;
      const usedSeed = outputs[4] ?? null;

      if (!texturedTarget) {
        throw new Error(
          `No GLB file path found in /generation_all outputs: ${JSON.stringify(outputs).slice(0, 800)}`,
        );
      }

      onProgress?.(`Downloading GLB outputs (textured=${texturedTarget.path || texturedTarget.url})...`);
      const fullBuffer = await this._downloadFile(texturedTarget, signal);
      const fullStats = parseGlbStats(fullBuffer);

      let previewBuffer;
      if (shapeTarget && (shapeTarget.path !== texturedTarget.path || shapeTarget.url !== texturedTarget.url)) {
        try {
          const shapeRaw = await this._downloadFile(shapeTarget, signal);
          const shapeStats = parseGlbStats(shapeRaw);
          previewBuffer = shapeStats.hasPbrTextures ? stripGlbToClayPreview(shapeRaw) : shapeRaw;
        } catch {
          previewBuffer = stripGlbToClayPreview(fullBuffer);
        }
      } else {
        previewBuffer = stripGlbToClayPreview(fullBuffer);
      }

      // Final safety guarantee: never expose PBR textures inside preview.glb
      const previewStats = parseGlbStats(previewBuffer);
      if (previewStats.hasPbrTextures) {
        previewBuffer = stripGlbToClayPreview(previewBuffer);
      }

      const tDone = Date.now();
      return {
        previewBuffer,
        fullBuffer,
        metadata: {
          transport: this.resolvedTransport,
          usedSeed,
          remoteMeshStats,
          fullStats,
          previewStats: parseGlbStats(previewBuffer),
          timingsMs: {
            upload: tUpload - t0,
            inference: tGen - tUpload,
            downloadAndStrip: tDone - tGen,
            total: tDone - t0,
          },
        },
      };
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup failure
      }
    }
  }
}
