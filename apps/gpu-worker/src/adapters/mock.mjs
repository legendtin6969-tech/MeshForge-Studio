import { ModelAdapter } from './base.mjs';
import { buildSyntheticTestGlb, parseGlbStats } from '../../../../packages/core/src/glb-utils.mjs';

/**
 * Fast deterministic adapter for automated E2E tests and UI development without GPU usage.
 * Supports triggering controlled failures via MOCK_FAIL_NEXT or env MOCK_FAIL_ALL=true.
 */
export class MockAdapter extends ModelAdapter {
  constructor(options = {}) {
    super('mock_test');
    this.delayMs = Number(options.delayMs ?? process.env.MOCK_DELAY_MS ?? 250);
    this.failIf = options.failIf || null;
  }

  async generate({ inputBuffer, signal }) {
    if (this.delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, this.delayMs);
        if (signal) {
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new Error('Aborted by signal'));
            },
            { once: true },
          );
        }
      });
    }

    if (process.env.MOCK_FAIL_ALL === 'true' || (this.failIf && this.failIf(inputBuffer))) {
      throw new Error('Simulated GPU inference failure (no quota should be charged).');
    }

    const fullBuffer = buildSyntheticTestGlb({ textured: true });
    const previewBuffer = buildSyntheticTestGlb({ textured: false });
    return {
      previewBuffer,
      fullBuffer,
      metadata: {
        engine: 'mock_test',
        fullStats: parseGlbStats(fullBuffer),
        previewStats: parseGlbStats(previewBuffer),
      },
    };
  }
}
