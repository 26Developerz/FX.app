CREATE TABLE IF NOT EXISTS scanner_feature_snapshots (
  snapshot_id UUID PRIMARY KEY,
  strategy_run_id UUID NOT NULL,
  pair VARCHAR(12) NOT NULL,
  market_event_time TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  calculated_at TIMESTAMPTZ NOT NULL,
  feature_version VARCHAR(64) NOT NULL,
  configuration_hash VARCHAR(71) NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (market_event_time <= received_at AND received_at <= calculated_at),
  CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX IF NOT EXISTS scanner_feature_snapshots_pair_time_idx
  ON scanner_feature_snapshots (pair, market_event_time);

CREATE TABLE IF NOT EXISTS scanner_candidates (
  candidate_id UUID PRIMARY KEY,
  snapshot_id UUID NOT NULL REFERENCES scanner_feature_snapshots(snapshot_id),
  strategy_run_id UUID NOT NULL,
  pair VARCHAR(12) NOT NULL,
  side VARCHAR(4) NOT NULL CHECK (side IN ('BUY', 'SELL')),
  setup_type VARCHAR(40) NOT NULL CHECK (setup_type IN (
    'TREND_CONTINUATION', 'SUPPORT_BOUNCE', 'RESISTANCE_REJECTION',
    'BREAKOUT_IMMEDIATE', 'BREAKOUT_PULLBACK', 'FAILED_BREAKOUT_FADE',
    'TREND_PULLBACK', 'VOLATILITY_EXPANSION'
  )),
  lifecycle_state VARCHAR(24) NOT NULL CHECK (lifecycle_state IN (
    'DETECTED', 'WATCHING', 'ARMED', 'LOCKED', 'INTENT_CREATED',
    'EXPIRED', 'INVALIDATED'
  )),
  deterministic_score NUMERIC(10, 6) NOT NULL CHECK (
    deterministic_score >= 0 AND deterministic_score <= 1
  ),
  final_score NUMERIC(10, 4) CHECK (final_score >= 0 AND final_score <= 100),
  detected_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  intent_created BOOLEAN NOT NULL DEFAULT FALSE,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > detected_at),
  CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX IF NOT EXISTS scanner_candidates_snapshot_idx
  ON scanner_candidates (snapshot_id);
CREATE INDEX IF NOT EXISTS scanner_candidates_setup_time_idx
  ON scanner_candidates (setup_type, detected_at);

CREATE TABLE IF NOT EXISTS scanner_candidate_events (
  event_id UUID PRIMARY KEY,
  candidate_id UUID NOT NULL REFERENCES scanner_candidates(candidate_id),
  state VARCHAR(24) NOT NULL CHECK (state IN (
    'DETECTED', 'WATCHING', 'ARMED', 'LOCKED', 'INTENT_CREATED',
    'EXPIRED', 'INVALIDATED'
  )),
  occurred_at TIMESTAMPTZ NOT NULL,
  correlation_id UUID NOT NULL,
  causation_id UUID,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX IF NOT EXISTS scanner_candidate_events_candidate_time_idx
  ON scanner_candidate_events (candidate_id, occurred_at);

CREATE TABLE IF NOT EXISTS scanner_candidate_locks (
  opportunity_key TEXT PRIMARY KEY,
  candidate_id UUID NOT NULL REFERENCES scanner_candidates(candidate_id),
  locked_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK (expires_at > locked_at)
);

CREATE INDEX IF NOT EXISTS scanner_candidate_locks_expiry_idx
  ON scanner_candidate_locks (expires_at);

DROP TRIGGER IF EXISTS scanner_feature_snapshots_immutable ON scanner_feature_snapshots;
CREATE TRIGGER scanner_feature_snapshots_immutable
  BEFORE UPDATE OR DELETE ON scanner_feature_snapshots
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();

DROP TRIGGER IF EXISTS scanner_candidates_immutable ON scanner_candidates;
CREATE TRIGGER scanner_candidates_immutable
  BEFORE UPDATE OR DELETE ON scanner_candidates
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();

DROP TRIGGER IF EXISTS scanner_candidate_events_immutable ON scanner_candidate_events;
CREATE TRIGGER scanner_candidate_events_immutable
  BEFORE UPDATE OR DELETE ON scanner_candidate_events
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();