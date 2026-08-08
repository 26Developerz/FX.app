BEGIN;

CREATE TABLE fx_experience_aggregates (
  aggregate_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pair VARCHAR(6) NOT NULL,
  setup_type VARCHAR(64) NOT NULL,
  side VARCHAR(4) NOT NULL CHECK (side IN ('BUY', 'SELL')),
  trend_regime VARCHAR(64) NOT NULL,
  volatility_regime VARCHAR(64) NOT NULL,
  session VARCHAR(32) NOT NULL,
  strategy_version VARCHAR(64) NOT NULL,
  feature_version VARCHAR(64) NOT NULL,
  sample_count BIGINT NOT NULL DEFAULT 0,
  wins BIGINT NOT NULL DEFAULT 0,
  losses BIGINT NOT NULL DEFAULT 0,
  stops BIGINT NOT NULL DEFAULT 0,
  mean_net_r NUMERIC(18,8) NOT NULL DEFAULT 0,
  variance_net_r NUMERIC(18,8) NOT NULL DEFAULT 0,
  mean_mfe_r NUMERIC(18,8) NOT NULL DEFAULT 0,
  mean_mae_r NUMERIC(18,8) NOT NULL DEFAULT 0,
  first_observed_at TIMESTAMPTZ NOT NULL,
  last_observed_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (
    pair, setup_type, side, trend_regime, volatility_regime, session,
    strategy_version, feature_version
  )
);

CREATE TABLE active_memory_catalog (
  experience_id UUID PRIMARY KEY,
  outcome_id UUID NOT NULL REFERENCES opportunity_outcomes(outcome_id),
  chroma_id TEXT NOT NULL UNIQUE,
  pair VARCHAR(6) NOT NULL,
  feature_version VARCHAR(64) NOT NULL,
  embedding_version VARCHAR(64) NOT NULL,
  information_value DOUBLE PRECISION NOT NULL CHECK (information_value >= 0),
  retrieval_count BIGINT NOT NULL DEFAULT 0,
  protected_memory BOOLEAN NOT NULL DEFAULT FALSE,
  state VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
    CHECK (state IN ('ACTIVE', 'ARCHIVE_PENDING', 'ARCHIVED', 'REMOVED')),
  archive_object TEXT,
  archive_sha256 VARCHAR(64),
  selected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_retrieved_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  removed_from_chroma_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX active_memory_catalog_budget_idx
  ON active_memory_catalog (state, pair, information_value);

CREATE TABLE storage_archive_manifests (
  archive_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_type VARCHAR(32) NOT NULL,
  local_path TEXT NOT NULL,
  object_name TEXT NOT NULL UNIQUE,
  sha256 VARCHAR(64) NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  state VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (state IN ('PENDING', 'VERIFIED', 'LOCAL_DELETED', 'FAILED')),
  verified_at TIMESTAMPTZ,
  local_deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;