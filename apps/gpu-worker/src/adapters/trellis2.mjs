import { ModelAdapter } from './base.mjs';
import { parseGlbStats, stripGlbToClayPreview } from '../../../../packages/core/src/glb-utils.mjs';

/**
 * Pluggable HTTP adapter skeleton for MIT-licensed Microsoft TRELLIS.2 (or Pixal3D)
 * intended as the primary global commercial generation backend after compliance sign-off.
 *
 * Expected target API contract:
 *   POST {TRELLIS2_API_URL}/v1/generate (multipart/form-data: image, remove_bg)
 *   Returns binary GLB v2 (with full PBR textures) or JSON with { glb_base64 }.
 */
export class Trellis2Adapter extends ModelAdapter {
  constructor(options = {}) {
    super('trellis2_mit');
    this.apiUrl = (options.apiUrl || process.env.TRELLIS2_API_URL || 'http://127.0.0.1:8196').replace(/\/+$/, '');
  }

  async generate({ inputBuffer, inputExt = 'png', removeBg = true, signal }) {
    const fd = new FormData();
    const mime = inputExt === 'png' ? 'image/png' : inputExt === 'webp' ? 'image/webp' : 'image/jpeg';
    fd.append('image', new Blob([inputBuffer], { type: mime }), `input.${inputExt}`);
    fd.append('remove_bg', String(removeBg));

    const res = await fetch(`${this.apiUrl}/v1/generate`, {
      method: 'POST',
      body: fd,
      signal,
    });
    if (!res.ok) {
      throw new Error(`TRELLIS.2 adapter failed: HTTP ${res.status}`);
    }

    const contentType = res.headers.get('content-type') || '';
    let fullBuffer;
    if (contentType.includes('application/json')) {
      const json = await res.json();
      if (!json.glb_base64) throw new Error('TRELLIS.2 response missing glb_base64');
      fullBuffer = Buffer.from(json.glb_base64, 'base64');
    } else {
      fullBuffer = Buffer.from(await res.arrayBuffer());
    }

    const fullStats = parseGlbStats(fullBuffer);
    const previewBuffer = stripGlbToClayPreview(fullBuffer);
    return {
      previewBuffer,
      fullBuffer,
      metadata: { fullStats, engine: 'trellis2_mit' },
    };
  }
}
