import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { generateRecoveryCode } from '../../../packages/core/src/security.mjs';

export function createDatabase(dataDir, config) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'meshforge.sqlite');
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      recovery_code TEXT UNIQUE NOT NULL,
      wallet_address TEXT,
      ip_hash TEXT,
      ua_hash TEXT,
      free_remaining INTEGER NOT NULL DEFAULT 3,
      free_reserved INTEGER NOT NULL DEFAULT 0,
      paid_credits INTEGER NOT NULL DEFAULT 0,
      paid_reserved INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_wallet ON sessions(wallet_address);
    CREATE INDEX IF NOT EXISTS idx_sessions_ip ON sessions(ip_hash);

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      idempotency_key TEXT,
      input_sha256 TEXT NOT NULL,
      input_ext TEXT NOT NULL,
      input_size INTEGER NOT NULL,
      remove_bg INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL,
      quota_source TEXT NOT NULL,
      entitlement TEXT NOT NULL,
      error_code TEXT,
      error_message TEXT,
      worker_id TEXT,
      model_adapter TEXT,
      mesh_stats_json TEXT,
      preview_size INTEGER,
      full_size INTEGER,
      created_at INTEGER NOT NULL,
      claimed_at INTEGER,
      heartbeat_at INTEGER,
      completed_at INTEGER,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_session ON jobs(session_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_jobs_idem ON jobs(session_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_jobs_sha ON jobs(session_id, input_sha256, created_at DESC);

    CREATE TABLE IF NOT EXISTS payment_intents (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      job_id TEXT,
      sku TEXT NOT NULL,
      amount_usd TEXT NOT NULL,
      amount_test_eth TEXT NOT NULL,
      amount_wei_hex TEXT NOT NULL,
      chain_id TEXT NOT NULL,
      to_address TEXT NOT NULL,
      status TEXT NOT NULL,
      tx_hash TEXT UNIQUE,
      wallet_address TEXT,
      provider TEXT NOT NULL,
      error_code TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      verified_at INTEGER,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    );

    CREATE INDEX IF NOT EXISTS idx_payments_session ON payment_intents(session_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS workers (
      id TEXT PRIMARY KEY,
      model_adapter TEXT NOT NULL,
      status TEXT NOT NULL,
      last_heartbeat_at INTEGER NOT NULL,
      jobs_completed INTEGER NOT NULL DEFAULT 0,
      jobs_failed INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS moderation_events (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      stage TEXT NOT NULL,
      decision TEXT NOT NULL,
      category TEXT,
      reason_code TEXT,
      policy_region TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mod_events_created ON moderation_events(created_at DESC);

    CREATE TABLE IF NOT EXISTS abuse_reports (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      job_id TEXT,
      report_type TEXT NOT NULL,
      description TEXT NOT NULL,
      contact TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at INTEGER NOT NULL
    );
  `);

  // Initialize default testing window state without overwriting operator changes
  const initIntake = config.defaultIntakeEnabled ? '1' : '0';
  db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('intake_enabled', ?, ?)`,
  ).run(initIntake, Date.now());

  function runInTx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    }
  }

  function refundJobQuota(job) {
    if (!job) return;
    const now = Date.now();
    if (job.quota_source === 'free') {
      db.prepare(
        `UPDATE sessions
         SET free_remaining = MIN(?, free_remaining + 1),
             free_reserved = MAX(0, free_reserved - 1),
             updated_at = ?
         WHERE id = ?`,
      ).run(config.freeQuotaInitial, now, job.session_id);
    } else if (job.quota_source === 'paid_credit') {
      db.prepare(
        `UPDATE sessions
         SET paid_credits = paid_credits + 1,
             paid_reserved = MAX(0, paid_reserved - 1),
             updated_at = ?
         WHERE id = ?`,
      ).run(now, job.session_id);
    }
  }

  function commitJobQuota(job) {
    if (!job) return;
    const now = Date.now();
    if (job.quota_source === 'free') {
      db.prepare(
        `UPDATE sessions
         SET free_reserved = MAX(0, free_reserved - 1),
             updated_at = ?
         WHERE id = ?`,
      ).run(now, job.session_id);
    } else if (job.quota_source === 'paid_credit') {
      db.prepare(
        `UPDATE sessions
         SET paid_reserved = MAX(0, paid_reserved - 1),
             updated_at = ?
         WHERE id = ?`,
      ).run(now, job.session_id);
    }
  }

  return {
    db,
    dbPath,
    runInTx,

    getSession(id) {
      if (!id) return null;
      return db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) || null;
    },

    getSessionByRecoveryCode(code) {
      if (!code) return null;
      return db.prepare('SELECT * FROM sessions WHERE recovery_code = ?').get(code.trim().toUpperCase()) || null;
    },

    getSessionByWallet(walletAddress) {
      if (!walletAddress) return null;
      return (
        db
          .prepare('SELECT * FROM sessions WHERE LOWER(wallet_address) = LOWER(?) ORDER BY updated_at DESC LIMIT 1')
          .get(walletAddress) || null
      );
    },

    createSession({ ipHash, uaHash }) {
      const now = Date.now();
      const id = `ses_${randomUUID().replace(/-/g, '')}`;
      let recoveryCode = generateRecoveryCode();
      for (let i = 0; i < 5; i++) {
        const exists = db.prepare('SELECT 1 FROM sessions WHERE recovery_code = ?').get(recoveryCode);
        if (!exists) break;
        recoveryCode = generateRecoveryCode();
      }
      db.prepare(
        `INSERT INTO sessions (id, recovery_code, ip_hash, ua_hash, free_remaining, free_reserved, paid_credits, paid_reserved, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?)`,
      ).run(id, recoveryCode, ipHash || null, uaHash || null, config.freeQuotaInitial, now, now);
      return this.getSession(id);
    },

    listSessionJobs(sessionId, limit = 15) {
      return db
        .prepare('SELECT * FROM jobs WHERE session_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(sessionId, limit);
    },

    getJob(jobId) {
      return db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) || null;
    },

    getQueueDepth() {
      const row = db.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('queued', 'processing')`).get();
      return Number(row?.cnt || 0);
    },

    getQueuePosition(job) {
      if (!job || job.status !== 'queued') return 0;
      const row = db
        .prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'queued' AND created_at <= ?`)
        .get(job.created_at);
      return Number(row?.cnt || 1);
    },

    createJobAtomic({ sessionId, idempotencyKey, inputSha256, inputExt, inputSize, removeBg = true }) {
      const now = Date.now();
      return runInTx(() => {
        // 1. Check explicit idempotency key within same session
        if (idempotencyKey) {
          const existing = db
            .prepare('SELECT * FROM jobs WHERE session_id = ? AND idempotency_key = ? ORDER BY created_at DESC LIMIT 1')
            .get(sessionId, idempotencyKey);
          if (existing) {
            return { deduplicated: true, job: existing };
          }
        }

        // 2. Check rapid duplicate upload of identical image hash within dedupe window
        const dedupeCutoff = now - config.dedupeWindowMs;
        const dupSha = db
          .prepare(
            `SELECT * FROM jobs
             WHERE session_id = ? AND input_sha256 = ? AND created_at >= ?
               AND status IN ('queued', 'processing', 'succeeded')
             ORDER BY created_at DESC LIMIT 1`,
          )
          .get(sessionId, inputSha256, dedupeCutoff);
        if (dupSha) {
          return { deduplicated: true, job: dupSha };
        }

        // 3. Enforce queue depth cap
        const qDepth = Number(
          db.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('queued', 'processing')`).get()?.cnt || 0,
        );
        if (qDepth >= config.maxQueueDepth) {
          const err = new Error(`Generation queue is full (${config.maxQueueDepth} active jobs). Please try again shortly.`);
          err.code = 'QUEUE_FULL';
          err.status = 503;
          throw err;
        }

        // 4. Atomic quota check & reservation
        const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
        if (!session) {
          const err = new Error('Session not found');
          err.code = 'SESSION_NOT_FOUND';
          err.status = 401;
          throw err;
        }

        let quotaSource = 'preview_only';
        let entitlement = 'locked';

        if (session.free_remaining > 0) {
          const res = db
            .prepare(
              `UPDATE sessions
               SET free_remaining = free_remaining - 1,
                   free_reserved = free_reserved + 1,
                   updated_at = ?
               WHERE id = ? AND free_remaining > 0`,
            )
            .run(now, sessionId);
          if (res.changes === 1) {
            quotaSource = 'free';
            entitlement = 'unlocked';
          }
        } else if (session.paid_credits > 0) {
          const res = db
            .prepare(
              `UPDATE sessions
               SET paid_credits = paid_credits - 1,
                   paid_reserved = paid_reserved + 1,
                   updated_at = ?
               WHERE id = ? AND paid_credits > 0`,
            )
            .run(now, sessionId);
          if (res.changes === 1) {
            quotaSource = 'paid_credit';
            entitlement = 'unlocked';
          }
        }

        const jobId = `job_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
        const expiresAt = now + config.jobTtlHours * 60 * 60 * 1000;

        db.prepare(
          `INSERT INTO jobs (
             id, session_id, idempotency_key, input_sha256, input_ext, input_size,
             remove_bg, status, quota_source, entitlement, created_at, expires_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
        ).run(
          jobId,
          sessionId,
          idempotencyKey || null,
          inputSha256,
          inputExt,
          inputSize,
          removeBg ? 1 : 0,
          quotaSource,
          entitlement,
          now,
          expiresAt,
        );

        const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
        return { deduplicated: false, job };
      });
    },

    cancelJobAtomic(jobId, sessionId) {
      return runInTx(() => {
        const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
        if (!job) return { error: 'NOT_FOUND', status: 404 };
        if (job.session_id !== sessionId) return { error: 'FORBIDDEN', status: 403 };
        if (job.status === 'cancelled') return { job, alreadyCancelled: true };
        if (job.status !== 'queued' && job.status !== 'processing') {
          return { error: 'CANNOT_CANCEL', status: 409, job };
        }
        const now = Date.now();
        db.prepare(
          `UPDATE jobs SET status = 'cancelled', error_code = 'USER_CANCELLED', error_message = 'Cancelled by user. Quota refunded.', completed_at = ? WHERE id = ?`,
        ).run(now, jobId);
        refundJobQuota(job);
        return { job: db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId), refunded: job.quota_source !== 'preview_only' };
      });
    },

    sweepTimeouts() {
      const now = Date.now();
      const timeoutCutoff = now - config.jobTimeoutSeconds * 1000;
      return runInTx(() => {
        const stale = db
          .prepare(
            `SELECT * FROM jobs
             WHERE status = 'processing' AND COALESCE(heartbeat_at, claimed_at, created_at) < ?`,
          )
          .all(timeoutCutoff);
        for (const job of stale) {
          db.prepare(
            `UPDATE jobs
             SET status = 'timed_out',
                 error_code = 'JOB_TIMEOUT',
                 error_message = 'Generation timed out before completion. No quota was deducted.',
                 completed_at = ?
             WHERE id = ? AND status = 'processing'`,
          ).run(now, job.id);
          refundJobQuota(job);
        }
        return stale.length;
      });
    },

    upsertWorkerHeartbeat({ workerId, modelAdapter = 'unknown', status = 'idle' }) {
      const now = Date.now();
      const existing = db.prepare('SELECT id FROM workers WHERE id = ?').get(workerId);
      if (existing) {
        db.prepare('UPDATE workers SET model_adapter = ?, status = ?, last_heartbeat_at = ? WHERE id = ?').run(
          modelAdapter,
          status,
          now,
          workerId,
        );
      } else {
        db.prepare(
          'INSERT INTO workers (id, model_adapter, status, last_heartbeat_at, jobs_completed, jobs_failed) VALUES (?, ?, ?, ?, 0, 0)',
        ).run(workerId, modelAdapter, status, now);
      }
    },

    claimNextJob({ workerId, modelAdapter }) {
      this.sweepTimeouts();
      const now = Date.now();
      return runInTx(() => {
        this.upsertWorkerHeartbeat({ workerId, modelAdapter, status: 'idle' });
        const job = db.prepare(`SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1`).get();
        if (!job) return null;
        const res = db
          .prepare(
            `UPDATE jobs
             SET status = 'processing', worker_id = ?, model_adapter = ?, claimed_at = ?, heartbeat_at = ?
             WHERE id = ? AND status = 'queued'`,
          )
          .run(workerId, modelAdapter, now, now, job.id);
        if (res.changes !== 1) return null;
        this.upsertWorkerHeartbeat({ workerId, modelAdapter, status: 'busy' });
        return db.prepare('SELECT * FROM jobs WHERE id = ?').get(job.id);
      });
    },

    heartbeatJob({ jobId, workerId, modelAdapter }) {
      const now = Date.now();
      const job = this.getJob(jobId);
      if (!job) return { exists: false, cancelled: true };
      this.upsertWorkerHeartbeat({
        workerId,
        modelAdapter: modelAdapter || job.model_adapter || 'unknown',
        status: job.status === 'processing' ? 'busy' : 'idle',
      });
      if (job.status === 'cancelled' || job.status === 'timed_out') {
        return { exists: true, cancelled: true, status: job.status };
      }
      if (job.status === 'processing') {
        db.prepare('UPDATE jobs SET heartbeat_at = ? WHERE id = ?').run(now, jobId);
      }
      return { exists: true, cancelled: false, status: job.status };
    },

    completeJobAtomic({ jobId, workerId, modelAdapter, meshStats, previewSize, fullSize }) {
      const now = Date.now();
      return runInTx(() => {
        const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
        if (!job) return { ok: false, code: 'NOT_FOUND', status: 404 };
        if (job.status === 'cancelled' || job.status === 'timed_out') {
          return { ok: false, code: 'JOB_ABORTED', status: 409, job };
        }
        if (job.status === 'succeeded') {
          return { ok: true, alreadyCompleted: true, job };
        }
        db.prepare(
          `UPDATE jobs
           SET status = 'succeeded',
               worker_id = COALESCE(?, worker_id),
               model_adapter = COALESCE(?, model_adapter),
               mesh_stats_json = ?,
               preview_size = ?,
               full_size = ?,
               heartbeat_at = ?,
               completed_at = ?
           WHERE id = ?`,
        ).run(workerId || null, modelAdapter || null, JSON.stringify(meshStats), previewSize, fullSize, now, now, jobId);
        commitJobQuota(job);
        if (workerId) {
          db.prepare('UPDATE workers SET jobs_completed = jobs_completed + 1, status = ?, last_heartbeat_at = ? WHERE id = ?').run(
            'idle',
            now,
            workerId,
          );
        }
        return { ok: true, job: db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) };
      });
    },

    failJobAtomic({ jobId, workerId, errorCode, errorMessage }) {
      const now = Date.now();
      return runInTx(() => {
        const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
        if (!job) return { ok: false, code: 'NOT_FOUND', status: 404 };
        if (job.status === 'cancelled' || job.status === 'timed_out' || job.status === 'failed') {
          return { ok: true, alreadyFinal: true, job };
        }
        db.prepare(
          `UPDATE jobs
           SET status = 'failed',
               error_code = ?,
               error_message = ?,
               completed_at = ?
           WHERE id = ?`,
        ).run(errorCode || 'GENERATION_FAILED', String(errorMessage || '3D generation failed. No quota was deducted.').slice(0, 300), now, jobId);
        refundJobQuota(job);
        if (workerId) {
          db.prepare('UPDATE workers SET jobs_failed = jobs_failed + 1, status = ?, last_heartbeat_at = ? WHERE id = ?').run(
            'idle',
            now,
            workerId,
          );
        }
        return { ok: true, job: db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId), refunded: job.quota_source !== 'preview_only' };
      });
    },

    createPaymentIntent({ sessionId, jobId, params }) {
      const now = Date.now();
      const id = `pay_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
      const expiresAt = now + 30 * 60 * 1000;
      db.prepare(
        `INSERT INTO payment_intents (
           id, session_id, job_id, sku, amount_usd, amount_test_eth, amount_wei_hex,
           chain_id, to_address, status, provider, created_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      ).run(
        id,
        sessionId,
        jobId || null,
        params.sku,
        params.amountUsd,
        params.amountTestEth,
        params.amountWeiHex,
        params.chainId,
        params.toAddress,
        params.provider,
        now,
        expiresAt,
      );
      return db.prepare('SELECT * FROM payment_intents WHERE id = ?').get(id);
    },

    getPaymentIntent(intentId) {
      return db.prepare('SELECT * FROM payment_intents WHERE id = ?').get(intentId) || null;
    },

    markPaymentFailed({ intentId, errorCode }) {
      db.prepare(`UPDATE payment_intents SET status = 'failed', error_code = ? WHERE id = ? AND status = 'pending'`).run(
        errorCode || 'TX_FAILED',
        intentId,
      );
      return this.getPaymentIntent(intentId);
    },

    confirmPaymentAtomic({ intentId, sessionId, txHash, walletAddress }) {
      const now = Date.now();
      return runInTx(() => {
        const intent = db.prepare('SELECT * FROM payment_intents WHERE id = ?').get(intentId);
        if (!intent) return { ok: false, code: 'INTENT_NOT_FOUND', status: 404 };
        if (intent.session_id !== sessionId) return { ok: false, code: 'FORBIDDEN', status: 403 };
        if (intent.status === 'confirmed') return { ok: true, alreadyConfirmed: true, intent };

        // Prevent replay of the same tx_hash across different intents
        const dupTx = db
          .prepare('SELECT id FROM payment_intents WHERE LOWER(tx_hash) = LOWER(?) AND id != ?')
          .get(txHash, intentId);
        if (dupTx) {
          return { ok: false, code: 'TX_HASH_ALREADY_USED', status: 409 };
        }

        db.prepare(
          `UPDATE payment_intents
           SET status = 'confirmed', tx_hash = ?, wallet_address = ?, error_code = NULL, verified_at = ?
           WHERE id = ?`,
        ).run(txHash, walletAddress || null, now, intentId);

        if (walletAddress) {
          db.prepare('UPDATE sessions SET wallet_address = ?, updated_at = ? WHERE id = ?').run(
            walletAddress.toLowerCase(),
            now,
            sessionId,
          );
        }

        let unlockedJobId = null;
        let creditsAdded = 0;

        if (intent.sku === 'single_unlock' && intent.job_id) {
          db.prepare(`UPDATE jobs SET entitlement = 'unlocked' WHERE id = ? AND session_id = ?`).run(
            intent.job_id,
            sessionId,
          );
          unlockedJobId = intent.job_id;
        } else if (intent.sku === 'credit_pack_5') {
          const credits = config.skus.credit_pack_5.credits || 5;
          db.prepare('UPDATE sessions SET paid_credits = paid_credits + ?, updated_at = ? WHERE id = ?').run(
            credits,
            now,
            sessionId,
          );
          creditsAdded = credits;
        }

        return {
          ok: true,
          intent: db.prepare('SELECT * FROM payment_intents WHERE id = ?').get(intentId),
          session: db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId),
          unlockedJobId,
          creditsAdded,
        };
      });
    },

    getWorkersStatus() {
      const now = Date.now();
      const rows = db.prepare('SELECT * FROM workers ORDER BY last_heartbeat_at DESC').all();
      return rows.map((w) => ({
        id: w.id,
        modelAdapter: w.model_adapter,
        status: w.status,
        online: now - w.last_heartbeat_at <= config.workerOnlineWindowMs,
        lastHeartbeatAt: w.last_heartbeat_at,
        jobsCompleted: w.jobs_completed,
        jobsFailed: w.jobs_failed,
      }));
    },

    getExpiredJobIds() {
      const now = Date.now();
      return db
        .prepare('SELECT id FROM jobs WHERE expires_at < ?')
        .all(now)
        .map((r) => r.id);
    },

    getAdminMetrics() {
      const countsRows = db.prepare('SELECT status, COUNT(*) AS cnt FROM jobs GROUP BY status').all();
      const counts = {
        total: 0,
        queued: 0,
        processing: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
        timed_out: 0,
      };
      for (const r of countsRows) {
        counts[r.status] = Number(r.cnt || 0);
        counts.total += Number(r.cnt || 0);
      }

      const terminalCount = counts.succeeded + counts.failed + counts.timed_out;
      const successRate = terminalCount > 0 ? Number(((counts.succeeded / terminalCount) * 100).toFixed(1)) : 100;

      const durations = db
        .prepare(
          `SELECT (completed_at - COALESCE(claimed_at, created_at)) AS dur_ms
           FROM jobs
           WHERE status = 'succeeded' AND completed_at IS NOT NULL
           ORDER BY dur_ms ASC`,
        )
        .all()
        .map((r) => Number(r.dur_ms || 0))
        .filter((d) => d > 0);

      const avgLatencySec =
        durations.length > 0 ? Number((durations.reduce((a, b) => a + b, 0) / durations.length / 1000).toFixed(1)) : 0;
      const p50LatencySec =
        durations.length > 0 ? Number((durations[Math.floor(durations.length * 0.5)] / 1000).toFixed(1)) : 0;
      const p95LatencySec =
        durations.length > 0
          ? Number((durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))] / 1000).toFixed(1))
          : 0;

      const paymentRows = db.prepare('SELECT status, COUNT(*) AS cnt FROM payment_intents GROUP BY status').all();
      const payments = { pending: 0, confirmed: 0, failed: 0 };
      for (const r of paymentRows) payments[r.status] = Number(r.cnt || 0);

      const activeSessions = Number(db.prepare('SELECT COUNT(*) AS cnt FROM sessions').get()?.cnt || 0);
      const intakeEnabled = this.isIntakeEnabled();

      // Aggregate moderation stats (NO user images, NO filenames)
      const modRows = db
        .prepare('SELECT decision, category, COUNT(*) AS cnt FROM moderation_events GROUP BY decision, category')
        .all();
      const moderationStats = { allow: 0, reject: 0, error: 0, byCategory: {} };
      for (const r of modRows) {
        const c = Number(r.cnt || 0);
        if (r.decision === 'allow') moderationStats.allow += c;
        else if (r.decision === 'reject') {
          moderationStats.reject += c;
          const cat = r.category || 'other';
          moderationStats.byCategory[cat] = (moderationStats.byCategory[cat] || 0) + c;
        } else {
          moderationStats.error += c;
        }
      }

      const reports = db
        .prepare(
          'SELECT id, job_id, report_type, description, contact, status, created_at FROM abuse_reports ORDER BY created_at DESC LIMIT 20',
        )
        .all()
        .map((r) => ({
          id: r.id,
          jobId: r.job_id,
          reportType: r.report_type,
          description: r.description,
          contact: r.contact,
          status: r.status,
          createdAt: r.created_at,
        }));

      // Privacy-preserving recent job summary: NO user images, NO filenames, NO raw IPs!
      const recentJobs = db
        .prepare(
          `SELECT id, status, quota_source, entitlement, model_adapter, error_code,
                  preview_size, full_size, created_at, claimed_at, completed_at
           FROM jobs
           ORDER BY created_at DESC
           LIMIT 25`,
        )
        .all()
        .map((j) => ({
          id: j.id,
          status: j.status,
          quotaSource: j.quota_source,
          entitlement: j.entitlement,
          modelAdapter: j.model_adapter,
          errorCode: j.error_code,
          previewSize: j.preview_size,
          fullSize: j.full_size,
          durationSec:
            j.completed_at && j.claimed_at ? Number(((j.completed_at - j.claimed_at) / 1000).toFixed(1)) : null,
          createdAt: j.created_at,
        }));

      return {
        generatedAt: Date.now(),
        intakeEnabled,
        policyRegion: config.policyRegion,
        counts,
        successRate,
        latency: { avgSec: avgLatencySec, p50Sec: p50LatencySec, p95Sec: p95LatencySec },
        payments,
        moderation: moderationStats,
        reports,
        activeSessions,
        workers: this.getWorkersStatus(),
        recentJobs,
      };
    },

    isIntakeEnabled() {
      const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'intake_enabled'`).get();
      return row ? row.value === '1' : Boolean(config.defaultIntakeEnabled);
    },

    setIntakeEnabled(enabled) {
      const now = Date.now();
      db.prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES ('intake_enabled', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(enabled ? '1' : '0', now);
      return Boolean(enabled);
    },

    logModerationEvent({ sessionId, stage, decision, category, reasonCode, policyRegion }) {
      const id = `mod_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      db.prepare(
        `INSERT INTO moderation_events (id, session_id, stage, decision, category, reason_code, policy_region, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        sessionId || null,
        stage || 'input',
        decision,
        category || null,
        reasonCode || null,
        policyRegion || config.policyRegion,
        Date.now(),
      );
      return id;
    },

    createAbuseReport({ sessionId, jobId, reportType, description, contact }) {
      const id = `rpt_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      db.prepare(
        `INSERT INTO abuse_reports (id, session_id, job_id, report_type, description, contact, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
      ).run(
        id,
        sessionId || null,
        jobId || null,
        String(reportType || 'other').slice(0, 40),
        String(description || '').slice(0, 1000),
        contact ? String(contact).slice(0, 120) : null,
        Date.now(),
      );
      return { id, status: 'open' };
    },

    close() {
      db.close();
    },
  };
}
