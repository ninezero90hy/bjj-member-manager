CREATE TABLE production_maintenance (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  phase TEXT NOT NULL CHECK (phase IN ('open', 'running', 'changing', 'ready', 'failed')),
  operation_id TEXT,
  workflow_run TEXT,
  worker_version TEXT,
  CHECK (
    (phase = 'open' AND operation_id IS NULL AND workflow_run IS NULL AND worker_version IS NULL)
    OR (phase IN ('running', 'changing', 'failed') AND operation_id IS NOT NULL AND workflow_run IS NOT NULL AND worker_version IS NULL)
    OR (phase = 'ready' AND operation_id IS NOT NULL AND workflow_run IS NOT NULL AND worker_version IS NOT NULL)
  )
) STRICT;

INSERT INTO production_maintenance (id, phase) VALUES (1, 'open');

CREATE TABLE production_maintenance_requests (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('admin-member', 'admin-attendance', 'kiosk-attendance')),
  receipt_key TEXT,
  correlation TEXT,
  outcome TEXT NOT NULL DEFAULT 'running' CHECK (outcome IN ('running', 'unknown', 'verified')),
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX production_maintenance_requests_correlation ON production_maintenance_requests (correlation);

CREATE TABLE production_maintenance_worker_versions (
  id TEXT PRIMARY KEY NOT NULL
) STRICT;
