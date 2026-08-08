BEGIN;

CREATE TABLE strategy_backfill_checkpoints (
  job_name VARCHAR(64) PRIMARY KEY,
  last_created_at TIMESTAMPTZ,
  last_outcome_id UUID,
  processed_count BIGINT NOT NULL DEFAULT 0,
  state VARCHAR(16) NOT NULL DEFAULT 'READY'
    CHECK (state IN ('READY', 'RUNNING', 'BLOCKED', 'COMPLETED', 'FAILED')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;