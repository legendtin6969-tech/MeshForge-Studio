-- Pilot v3: persist admin-only GPU diagnostics on workers table
ALTER TABLE workers ADD COLUMN gpu_stats_json TEXT;
