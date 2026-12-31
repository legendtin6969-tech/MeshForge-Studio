/**
 * Base interface for pluggable Image-to-3D model adapters.
 * Decouples the control plane & worker daemon from any specific model or vendor
 * so Hunyuan3D-2.1 (local validation only) can be swapped cleanly for MIT-licensed TRELLIS.2 or Pixal3D.
 */
export class ModelAdapter {
  constructor(name) {
    this.name = name;
  }

  /**
   * @param {object} params
   * @param {Buffer} params.inputBuffer - Validated PNG/JPEG/WebP image buffer
   * @param {string} params.inputExt - 'png' | 'jpg' | 'webp'
   * @param {boolean} params.removeBg - Remove background flag
   * @param {AbortSignal} params.signal - Aborted when user cancels or job times out
   * @param {(msg: string) => void} [params.onProgress]
   * @returns {Promise<{ previewBuffer: Buffer, fullBuffer: Buffer, metadata: object }>}
   */
  async generate(_params) {
    throw new Error('Not implemented');
  }
}
