CREATE TABLE IF NOT EXISTS intent_reservations (
  account_id TEXT NOT NULL,
  mode VARCHAR(16) NOT NULL CHECK (mode IN ('BACKTEST', 'ADVISORY', 'PAPER', 'LIVE_SHADOW', 'LIVE_CANARY', 'LIVE')),
  intent_id UUID NOT NULL,
  client_request_id TEXT,
  state VARCHAR(32) NOT NULL CHECK (state IN ('RESERVED', 'SUBMITTING', 'UNKNOWN', 'ACKNOWLEDGED', 'PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'REJECTED', 'UNRESOLVED')),
  execution_attempt_id TEXT,
  broker_order_id TEXT,
  permanent_id TEXT,
  order_ref TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, mode, intent_id)
);

CREATE INDEX IF NOT EXISTS intent_reservations_state_idx
  ON intent_reservations (state, updated_at);

CREATE TABLE IF NOT EXISTS opportunity_snapshots (
  snapshot_id UUID PRIMARY KEY,
  candidate_id UUID NOT NULL UNIQUE,
  signal_id UUID NOT NULL UNIQUE,
  strategy_run_id UUID NOT NULL,
  pair VARCHAR(12) NOT NULL,
  side VARCHAR(4) NOT NULL CHECK (side IN ('BUY', 'SELL')),
  market_event_time TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  decision_time TIMESTAMPTZ NOT NULL,
  strategy_version VARCHAR(32) NOT NULL,
  feature_version VARCHAR(32) NOT NULL,
  normalization_version VARCHAR(32) NOT NULL,
  configuration_hash VARCHAR(71) NOT NULL,
  bid NUMERIC(16, 8) NOT NULL,
  ask NUMERIC(16, 8) NOT NULL,
  spread_pips NUMERIC(10, 4) NOT NULL,
  atr_pips NUMERIC(12, 4) NOT NULL,
  structure_regime VARCHAR(128) NOT NULL,
  feature_vector JSONB NOT NULL,
  feature_hash VARCHAR(71) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (market_event_time <= received_at AND received_at <= decision_time),
  CHECK (bid > 0 AND ask >= bid),
  CHECK (jsonb_typeof(feature_vector) = 'array')
);

CREATE INDEX IF NOT EXISTS opportunity_snapshots_decision_idx
  ON opportunity_snapshots (pair, decision_time);

CREATE TABLE IF NOT EXISTS opportunity_events (
  event_id UUID PRIMARY KEY,
  event_type VARCHAR(40) NOT NULL CHECK (event_type IN (
    'CANDIDATE_GENERATED', 'NO_SIGNAL', 'CHROMA_NEUTRAL', 'CHROMA_VETO',
    'CHROMA_ABSTENTION', 'RISK_VETO', 'ACCOUNT_HEALTH_VETO', 'PREVIEW_READY',
    'COMPLETED', 'CHROMA_UNAVAILABLE', 'CHROMA_LATE'
  )),
  candidate_id UUID NOT NULL,
  strategy_run_id UUID NOT NULL,
  signal_id UUID,
  snapshot_id UUID REFERENCES opportunity_snapshots(snapshot_id),
  intent_id UUID,
  occurred_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  correlation_id UUID NOT NULL,
  causation_id UUID,
  schema_version VARCHAR(32) NOT NULL,
  payload JSONB NOT NULL,
  payload_hash VARCHAR(71) NOT NULL
);

CREATE INDEX IF NOT EXISTS opportunity_events_candidate_time_idx
  ON opportunity_events (candidate_id, occurred_at);

ALTER TABLE veto_candidate_snapshots ADD COLUMN IF NOT EXISTS candidate_id UUID;
ALTER TABLE veto_candidate_snapshots ADD COLUMN IF NOT EXISTS signal_id UUID;
ALTER TABLE veto_candidate_snapshots ADD COLUMN IF NOT EXISTS snapshot_id UUID;
ALTER TABLE veto_candidate_snapshots ADD COLUMN IF NOT EXISTS intent_id UUID;
ALTER TABLE veto_candidate_snapshots ADD COLUMN IF NOT EXISTS client_request_id TEXT;
ALTER TABLE veto_candidate_snapshots ADD COLUMN IF NOT EXISTS pattern_document_id TEXT;
ALTER TABLE veto_candidate_snapshots ADD COLUMN IF NOT EXISTS paper_risk_usd NUMERIC(16, 4);
CREATE INDEX IF NOT EXISTS veto_candidate_snapshots_pattern_idx
  ON veto_candidate_snapshots (pattern_document_id) WHERE pattern_document_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS opportunity_outcomes (
  outcome_id UUID PRIMARY KEY,
  signal_id UUID NOT NULL REFERENCES opportunity_snapshots(signal_id),
  execution_id TEXT,
  pattern_document_id TEXT,
  outcome_type VARCHAR(20) NOT NULL CHECK (outcome_type IN ('ACTUAL', 'COUNTERFACTUAL')),
  label VARCHAR(32) NOT NULL CHECK (label IN ('TARGET_BEFORE_STOP', 'STOP_BEFORE_TARGET', 'NEITHER', 'UNTRADEABLE_COST', 'UNRESOLVED')),
  gross_return_r NUMERIC(16, 8) NOT NULL,
  net_return_r NUMERIC(16, 8) NOT NULL,
  gross_pips NUMERIC(16, 8) NOT NULL,
  net_profit_usd NUMERIC(16, 4) NOT NULL,
  maximum_favorable_excursion_r NUMERIC(16, 8),
  maximum_adverse_excursion_r NUMERIC(16, 8),
  label_definition_version VARCHAR(32) NOT NULL,
  execution_model_version VARCHAR(32),
  evaluation_closed_at TIMESTAMPTZ NOT NULL,
  outcome_known_at TIMESTAMPTZ NOT NULL,
  index_state VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (index_state IN ('PENDING', 'INDEXED')),
  indexed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (outcome_known_at >= evaluation_closed_at),
  UNIQUE (signal_id, outcome_type, label_definition_version)
);

CREATE INDEX IF NOT EXISTS opportunity_outcomes_pending_idx
  ON opportunity_outcomes (index_state, outcome_known_at);

CREATE OR REPLACE FUNCTION reject_immutable_trading_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is immutable and cannot be updated or deleted', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS opportunity_snapshots_immutable ON opportunity_snapshots;
CREATE TRIGGER opportunity_snapshots_immutable
  BEFORE UPDATE OR DELETE ON opportunity_snapshots
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();

DROP TRIGGER IF EXISTS opportunity_events_immutable ON opportunity_events;
CREATE TRIGGER opportunity_events_immutable
  BEFORE UPDATE OR DELETE ON opportunity_events
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();

DROP TRIGGER IF EXISTS opportunity_outcomes_immutable_economics ON opportunity_outcomes;
CREATE TRIGGER opportunity_outcomes_immutable_economics
  BEFORE UPDATE OF signal_id, execution_id, pattern_document_id, outcome_type, label,
    gross_return_r, net_return_r, maximum_favorable_excursion_r,
    maximum_adverse_excursion_r, gross_pips, net_profit_usd,
    label_definition_version, execution_model_version,
    evaluation_closed_at, outcome_known_at
  ON opportunity_outcomes
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();