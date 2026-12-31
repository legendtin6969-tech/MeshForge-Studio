import fs from 'node:fs';
import path from 'node:path';

/**
 * Isolated per-job private file storage.
 * Files live strictly outside `public/` and are never served statically.
 */
export function createPrivateStorage(storageDir) {
  const jobsRoot = path.join(path.resolve(storageDir), 'jobs');
  fs.mkdirSync(jobsRoot, { recursive: true });

  function safeJobDir(jobId) {
    if (!/^job_[a-zA-Z0-9_-]{4,40}$/.test(jobId)) {
      throw new Error('Invalid job ID for storage path');
    }
    const dir = path.join(jobsRoot, jobId);
    if (!dir.startsWith(jobsRoot + path.sep)) {
      throw new Error('Path traversal rejected');
    }
    return dir;
  }

  return {
    jobsRoot,

    writeInput(jobId, ext, buffer) {
      const dir = safeJobDir(jobId);
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, `input.${ext}`);
      fs.writeFileSync(filePath, buffer);
      return filePath;
    },

    readInput(jobId, ext) {
      const filePath = path.join(safeJobDir(jobId), `input.${ext}`);
      if (!fs.existsSync(filePath)) return null;
      return fs.readFileSync(filePath);
    },

    writeOutputs(jobId, { previewBuffer, fullBuffer }) {
      const dir = safeJobDir(jobId);
      fs.mkdirSync(dir, { recursive: true });
      const previewPath = path.join(dir, 'preview.glb');
      const fullPath = path.join(dir, 'full.glb');
      fs.writeFileSync(previewPath, previewBuffer);
      fs.writeFileSync(fullPath, fullBuffer);
      return { previewPath, fullPath };
    },

    getPreviewPath(jobId) {
      const p = path.join(safeJobDir(jobId), 'preview.glb');
      return fs.existsSync(p) ? p : null;
    },

    getFullPath(jobId) {
      const p = path.join(safeJobDir(jobId), 'full.glb');
      return fs.existsSync(p) ? p : null;
    },

    deleteJobDir(jobId) {
      try {
        const dir = safeJobDir(jobId);
        if (fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true });
          return true;
        }
      } catch {
        // Ignore cleanup failures
      }
      return false;
    },
  };
}
