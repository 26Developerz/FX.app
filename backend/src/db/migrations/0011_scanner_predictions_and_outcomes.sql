BEGIN;

ALTER TABLE scanner_candidates
  ADD COLUMN source VARCHAR(12) NOT NULL DEFAULT 'BACKTEST'
  CHECK (source IN ('BACKTEST', 'LIVE'));

CREATE TABLE scanner_candidate_predictions (
  prediction_id UUID PRIMARY KEY,
  candidate_id UUID NOT NULL REFERENCES scanner_candidates(candidate_id),
  model_version VARCHAR(64) NOT NULL,
  embedding_version VARCHAR(64) NOT NULL,
  retrieval_mode VARCHAR(32) NOT NULL,
  read_mode VARCHAR(16) NOT NULL CHECK (read_mode IN ('SHADOW', 'ACTIVE')),
  effective_sample_size DOUBLE PRECISION NOT NULL CHECK (effective_sample_size >= 0),
  p_target DOUBLE PRECISION NOT NULL CHECK (p_target BETWEEN 0 AND 1),
  p_stop DOUBLE PRECISION NOT NULL CHECK (p_stop BETWEEN 0 AND 1),
  p_profitable DOUBLE PRECISION NOT NULL CHECK (p_profitable BETWEEN 0 AND 1),
  expected_net_r DOUBLE PRECISION NOT NULL,
  expected_mfe_r DOUBLE PRECISION NOT NULL,
  expected_mae_r DOUBLE PRECISION NOT NULL,
  expected_holding_minutes DOUBLE PRECISION NOT NULL CHECK (expected_holding_minutes >= 0),
  novelty DOUBLE PRECISION NOT NULL CHECK (novelty BETWEEN 0 AND 1),
  confidence DOUBLE PRECISION NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  payload JSONB NOT NULL,
  decided_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (candidate_id, model_version)
);
CREATE INDEX scanner_candidate_predictions_calibration_idx
  ON scanner_candidate_predictions (model_version, decided_at);

CREATE TABLE scanner_candidate_outcomes (
  outcome_id UUID PRIMARY KEY,
  candidate_id UUID NOT NULL REFERENCES scanner_candidates(candidate_id),
  outcome_type VARCHAR(20) NOT NULL CHECK (outcome_type IN ('ACTUAL', 'COUNTERFACTUAL')),
  source VARCHAR(12) NOT NULL CHECK (source IN ('BACKTEST', 'LIVE')),
  label VARCHAR(32) NOT NULL,
  net_return_r DOUBLE PRECISION NOT NULL,
  maximum_favorable_excursion_r DOUBLE PRECISION NOT NULL,
  maximum_adverse_excursion_r DOUBLE PRECISION NOT NULL,
  holding_minutes DOUBLE PRECISION NOT NULL CHECK (holding_minutes >= 0),
  target_before_stop BOOLEAN NOT NULL,
  stop_before_target BOOLEAN NOT NULL,
  label_definition_version VARCHAR(64) NOT NULL,
  execution_model_version VARCHAR(64) NOT NULL,
  outcome_known_at TIMESTAMPTZ NOT NULL,
  index_state VARCHAR(16) NOT NULL DEFAULT 'PENDING'
    CHECK (index_state IN ('PENDING', 'INDEXED', 'SKIPPED')),
  indexed_at TIMESTAMPTZ,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (candidate_id, outcome_type, label_definition_version)
);
CREATE INDEX scanner_candidate_outcomes_pending_idx
  ON scanner_candidate_outcomes (index_state, outcome_known_at);

ALTER TABLE active_memory_catalog
  ALTER COLUMN outcome_id DROP NOT NULL,
  ADD COLUMN scanner_outcome_id UUID REFERENCES scanner_candidate_outcomes(outcome_id),
  ADD CONSTRAINT active_memory_catalog_single_outcome_check CHECK (
    (outcome_id IS NOT NULL AND scanner_outcome_id IS NULL) OR
    (outcome_id IS NULL AND scanner_outcome_id IS NOT NULL)
  );

COMMIT;