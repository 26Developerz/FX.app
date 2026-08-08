BEGIN;

CREATE TABLE deployment_generations (
  deployment_id UUID PRIMARY KEY,
  version TEXT NOT NULL,
  git_commit TEXT NOT NULL,
  build_hash VARCHAR(64) NOT NULL,
  config_hash VARCHAR(64) NOT NULL,
  strategy_version VARCHAR(64) NOT NULL,
  feature_version VARCHAR(64) NOT NULL,
  embedding_version VARCHAR(64) NOT NULL,
  migration_version INTEGER NOT NULL CHECK (migration_version >= 0),
  minimum_schema_version INTEGER NOT NULL CHECK (minimum_schema_version >= 0),
  maximum_schema_version INTEGER NOT NULL CHECK (maximum_schema_version >= minimum_schema_version),
  status VARCHAR(16) NOT NULL CHECK (
    status IN ('STAGED', 'VERIFYING', 'ACTIVE', 'FAILED', 'ROLLED_BACK')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activated_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  failure_reason TEXT
);

INSERT INTO deployment_generations (
  deployment_id, version, git_commit, build_hash, config_hash,
  strategy_version, feature_version, embedding_version,
  migration_version, minimum_schema_version, maximum_schema_version, status,
  activated_at, verified_at
) VALUES (
  '00000000-0000-4000-8000-000000000000', 'legacy-unverified', 'unknown',
  repeat('0', 64), repeat('0', 64), 'unknown', 'unknown', 'unknown',
  13, 0, 13, 'ROLLED_BACK', NOW(), NOW()
);

CREATE TABLE deployment_runtime_state (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  active_deployment_id UUID REFERENCES deployment_generations(deployment_id),
  previous_deployment_id UUID REFERENCES deployment_generations(deployment_id),
  update_deployment_id UUID REFERENCES deployment_generations(deployment_id),
  update_state VARCHAR(24) NOT NULL DEFAULT 'IDLE' CHECK (
    update_state IN (
      'IDLE', 'STAGING', 'VERIFYING_BUILD', 'MIGRATING', 'ACTIVATING',
      'VERIFYING_RUNTIME', 'COMPLETE', 'RECOVERING'
    )
  ),
  update_in_progress BOOLEAN NOT NULL DEFAULT FALSE,
  update_owner_id TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_heartbeat_at TIMESTAMPTZ,
  update_started_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (NOT update_in_progress OR update_deployment_id IS NOT NULL),
  CHECK (NOT update_in_progress OR update_state NOT IN ('IDLE', 'COMPLETE'))
);
INSERT INTO deployment_runtime_state (id) VALUES (1);

CREATE TABLE secure_runtime_state (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  intelligence_health VARCHAR(32) NOT NULL DEFAULT 'STATE_REBUILDING' CHECK (
    intelligence_health IN (
      'HEALTHY', 'MARKET_DATA_INTERRUPTED', 'MEMORY_INTERRUPTED',
      'STATE_REBUILDING', 'RECONCILING', 'DEGRADED'
    )
  ),
  security_integrity VARCHAR(16) NOT NULL DEFAULT 'VERIFYING' CHECK (
    security_integrity IN ('TRUSTED', 'SUSPECTED', 'QUARANTINED', 'REBUILDING', 'VERIFYING')
  ),
  release_authorized BOOLEAN NOT NULL DEFAULT FALSE,
  security_generation BIGINT NOT NULL DEFAULT 0 CHECK (security_generation >= 0),
  memory_generation BIGINT NOT NULL DEFAULT 0 CHECK (memory_generation >= 0),
  last_verified_checkpoint_id UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO secure_runtime_state (id) VALUES (1);

CREATE TABLE security_events (
  event_id UUID PRIMARY KEY,
  sequence BIGSERIAL NOT NULL UNIQUE,
  event_type VARCHAR(40) NOT NULL,
  reason TEXT NOT NULL,
  security_generation BIGINT NOT NULL CHECK (security_generation >= 0),
  occurred_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE recovery_events (
  event_id UUID PRIMARY KEY,
  sequence BIGSERIAL NOT NULL UNIQUE,
  pair VARCHAR(12),
  event_time_ms BIGINT NOT NULL,
  received_at_ms BIGINT NOT NULL,
  event_type VARCHAR(40) NOT NULL,
  payload JSONB NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX recovery_events_type_sequence_idx ON recovery_events (event_type, sequence);
CREATE INDEX recovery_events_pair_sequence_idx ON recovery_events (pair, sequence);

CREATE TABLE pair_market_continuity (
  pair VARCHAR(12) PRIMARY KEY,
  generation BIGINT NOT NULL DEFAULT 0 CHECK (generation >= 0),
  continuous BOOLEAN NOT NULL DEFAULT FALSE,
  last_continuous_market_ms BIGINT,
  missing_from_ms BIGINT,
  restored_at_ms BIGINT,
  missing_bars INTEGER NOT NULL DEFAULT 0 CHECK (missing_bars >= 0),
  feature_version VARCHAR(64) NOT NULL,
  feature_hash VARCHAR(64),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (continuous OR missing_from_ms IS NOT NULL),
  CHECK (NOT continuous OR missing_bars = 0)
);

CREATE TABLE intelligence_checkpoints (
  checkpoint_id UUID PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  environment VARCHAR(12) NOT NULL CHECK (environment IN ('BACKTEST', 'LIVE')),
  live_authority NUMERIC(6, 5) NOT NULL CHECK (live_authority BETWEEN 0 AND 1),
  strategy_version VARCHAR(64) NOT NULL,
  feature_version VARCHAR(64) NOT NULL,
  embedding_version VARCHAR(64) NOT NULL,
  last_market_timestamp_by_pair JSONB NOT NULL,
  last_market_sequence BIGINT NOT NULL DEFAULT 0 CHECK (last_market_sequence >= 0),
  last_candidate_sequence BIGINT NOT NULL DEFAULT 0 CHECK (last_candidate_sequence >= 0),
  last_outcome_sequence BIGINT NOT NULL DEFAULT 0 CHECK (last_outcome_sequence >= 0),
  last_chroma_write_sequence BIGINT NOT NULL DEFAULT 0 CHECK (last_chroma_write_sequence >= 0),
  last_learning_checkpoint TEXT NOT NULL,
  postgres_lsn TEXT,
  chroma_collection TEXT NOT NULL,
  previous_checkpoint_hash VARCHAR(64),
  checkpoint_hash VARCHAR(64) NOT NULL UNIQUE,
  kms_signature TEXT,
  archive_object TEXT,
  archive_generation TEXT,
  archive_verified_at TIMESTAMPTZ
);
ALTER TABLE secure_runtime_state
  ADD CONSTRAINT secure_runtime_checkpoint_fk
  FOREIGN KEY (last_verified_checkpoint_id)
  REFERENCES intelligence_checkpoints(checkpoint_id);

CREATE TABLE memory_index_watermarks (
  collection_name TEXT PRIMARY KEY,
  embedding_version VARCHAR(64) NOT NULL,
  latest_postgres_outcome_sequence BIGINT NOT NULL DEFAULT 0,
  latest_chroma_outcome_sequence BIGINT NOT NULL DEFAULT 0,
  last_verified_sequence BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (latest_postgres_outcome_sequence >= 0),
  CHECK (latest_chroma_outcome_sequence >= 0),
  CHECK (last_verified_sequence >= 0),
  CHECK (latest_chroma_outcome_sequence <= latest_postgres_outcome_sequence),
  CHECK (last_verified_sequence <= latest_chroma_outcome_sequence)
);

CREATE TABLE durable_jobs (
  job_id UUID PRIMARY KEY,
  stable_key TEXT NOT NULL UNIQUE,
  job_type VARCHAR(40) NOT NULL,
  payload JSONB NOT NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (
    state IN ('PENDING', 'RUNNING', 'COMPLETE', 'FAILED')
  ),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_owner_id TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (state <> 'RUNNING' OR (lease_owner_id IS NOT NULL AND lease_expires_at IS NOT NULL))
);
CREATE INDEX durable_jobs_claim_idx ON durable_jobs (state, lease_expires_at, created_at);

ALTER TABLE scanner_feature_snapshots
  ADD COLUMN feature_hash VARCHAR(71) NOT NULL
    DEFAULT 'sha256:0000000000000000000000000000000000000000000000000000000000000000';

ALTER TABLE scanner_candidates
  ADD COLUMN deployment_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000000'
    REFERENCES deployment_generations(deployment_id),
  ADD COLUMN security_generation BIGINT NOT NULL DEFAULT 0 CHECK (security_generation >= 0),
  ADD COLUMN market_generation BIGINT NOT NULL DEFAULT 0 CHECK (market_generation >= 0),
  ADD COLUMN memory_generation BIGINT NOT NULL DEFAULT 0 CHECK (memory_generation >= 0);

ALTER TABLE intent_reservations
  ADD COLUMN deployment_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000000'
    REFERENCES deployment_generations(deployment_id),
  ADD COLUMN security_generation BIGINT NOT NULL DEFAULT 0 CHECK (security_generation >= 0),
  ADD COLUMN market_generation BIGINT NOT NULL DEFAULT 0 CHECK (market_generation >= 0),
  ADD COLUMN memory_generation BIGINT NOT NULL DEFAULT 0 CHECK (memory_generation >= 0);

COMMIT;