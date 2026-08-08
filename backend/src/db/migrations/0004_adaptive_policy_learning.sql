CREATE TABLE IF NOT EXISTS adaptive_policy_envelopes (
  envelope_version VARCHAR(64) PRIMARY KEY,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS adaptive_policies (
  policy_id UUID PRIMARY KEY,
  parent_policy_id UUID,
  envelope_version VARCHAR(64) NOT NULL REFERENCES adaptive_policy_envelopes(envelope_version),
  setup_type VARCHAR(40) NOT NULL,
  pair_group VARCHAR(40) NOT NULL,
  status VARCHAR(24) NOT NULL CHECK (status IN (
    'CHALLENGER', 'SHADOW', 'PAPER', 'LIVE_CANARY', 'CHAMPION', 'SUSPENDED', 'RETIRED'
  )),
  policy_hash VARCHAR(71) NOT NULL,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS adaptive_policies_segment_idx
  ON adaptive_policies (setup_type, pair_group, created_at);

CREATE TABLE IF NOT EXISTS adaptive_policy_experiments (
  experiment_id UUID PRIMARY KEY,
  champion_policy_id UUID NOT NULL REFERENCES adaptive_policies(policy_id),
  challenger_policy_id UUID NOT NULL REFERENCES adaptive_policies(policy_id),
  evidence_window_start TIMESTAMPTZ NOT NULL,
  evidence_window_end TIMESTAMPTZ NOT NULL,
  validation_payload JSONB NOT NULL CHECK (jsonb_typeof(validation_payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (evidence_window_end >= evidence_window_start)
);

CREATE INDEX IF NOT EXISTS adaptive_policy_experiments_challenger_idx
  ON adaptive_policy_experiments (challenger_policy_id, created_at);

CREATE TABLE IF NOT EXISTS adaptive_policy_promotions (
  promotion_id UUID PRIMARY KEY,
  policy_id UUID NOT NULL REFERENCES adaptive_policies(policy_id),
  replaced_policy_id UUID,
  environment VARCHAR(20) NOT NULL CHECK (environment IN (
    'ADVISORY', 'BACKTEST', 'PAPER', 'LIVE_SHADOW', 'LIVE_CANARY', 'LIVE'
  )),
  action VARCHAR(16) NOT NULL CHECK (action IN ('PROMOTE', 'ROLLBACK', 'SUSPEND')),
  from_status VARCHAR(24) NOT NULL,
  to_status VARCHAR(24) NOT NULL,
  reason TEXT NOT NULL,
  validation_hash VARCHAR(71) NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS adaptive_policy_promotions_environment_time_idx
  ON adaptive_policy_promotions (environment, occurred_at);

CREATE TABLE IF NOT EXISTS published_adaptive_policies (
  publication_id UUID PRIMARY KEY,
  policy_id UUID NOT NULL,
  policy_hash VARCHAR(71) NOT NULL,
  signature TEXT NOT NULL,
  environment VARCHAR(20) NOT NULL CHECK (environment IN (
    'ADVISORY', 'BACKTEST', 'PAPER', 'LIVE_SHADOW', 'LIVE_CANARY', 'LIVE'
  )),
  envelope_version VARCHAR(64) NOT NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at IS NULL OR expires_at > effective_at)
);

CREATE INDEX IF NOT EXISTS published_adaptive_policies_environment_effective_idx
  ON published_adaptive_policies (environment, effective_at);

DROP TRIGGER IF EXISTS adaptive_policy_envelopes_immutable ON adaptive_policy_envelopes;
CREATE TRIGGER adaptive_policy_envelopes_immutable
  BEFORE UPDATE OR DELETE ON adaptive_policy_envelopes
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();

DROP TRIGGER IF EXISTS adaptive_policies_immutable ON adaptive_policies;
CREATE TRIGGER adaptive_policies_immutable
  BEFORE UPDATE OR DELETE ON adaptive_policies
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();

DROP TRIGGER IF EXISTS adaptive_policy_experiments_immutable ON adaptive_policy_experiments;
CREATE TRIGGER adaptive_policy_experiments_immutable
  BEFORE UPDATE OR DELETE ON adaptive_policy_experiments
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();

DROP TRIGGER IF EXISTS adaptive_policy_promotions_immutable ON adaptive_policy_promotions;
CREATE TRIGGER adaptive_policy_promotions_immutable
  BEFORE UPDATE OR DELETE ON adaptive_policy_promotions
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();

DROP TRIGGER IF EXISTS published_adaptive_policies_immutable ON published_adaptive_policies;
CREATE TRIGGER published_adaptive_policies_immutable
  BEFORE UPDATE OR DELETE ON published_adaptive_policies
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_trading_record();