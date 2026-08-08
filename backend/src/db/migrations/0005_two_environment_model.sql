BEGIN;

CREATE TABLE IF NOT EXISTS trading_environment_state (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  environment TEXT NOT NULL CHECK (environment IN ('BACKTEST', 'LIVE')),
  live_boundary_crossed BOOLEAN NOT NULL DEFAULT FALSE,
  first_entered_live_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((environment = 'LIVE') = live_boundary_crossed),
  CHECK (NOT live_boundary_crossed OR first_entered_live_at IS NOT NULL)
);

INSERT INTO trading_environment_state (
  id,
  environment,
  live_boundary_crossed,
  first_entered_live_at
) VALUES (1, 'BACKTEST', FALSE, NULL)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION prevent_live_environment_regression() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.live_boundary_crossed AND NEW.environment <> 'LIVE' THEN
    RAISE EXCEPTION 'LIVE environment cannot regress to BACKTEST';
  END IF;

  IF NEW.environment = 'LIVE' THEN
    NEW.live_boundary_crossed := TRUE;
    NEW.first_entered_live_at := COALESCE(
      OLD.first_entered_live_at,
      NEW.first_entered_live_at,
      NOW()
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trading_environment_no_regression ON trading_environment_state;
CREATE TRIGGER trading_environment_no_regression
BEFORE UPDATE ON trading_environment_state
FOR EACH ROW EXECUTE FUNCTION prevent_live_environment_regression();

ALTER TABLE intent_reservations
  DROP CONSTRAINT IF EXISTS intent_reservations_mode_check;

ALTER TABLE intent_reservations
  ADD CONSTRAINT intent_reservations_mode_check
  CHECK (mode IN ('BACKTEST', 'LIVE')) NOT VALID;

ALTER TABLE adaptive_policies
  DROP CONSTRAINT IF EXISTS adaptive_policies_status_check;

ALTER TABLE adaptive_policies
  ADD CONSTRAINT adaptive_policies_status_check
  CHECK (status IN ('CHALLENGER', 'CHAMPION', 'SUSPENDED', 'RETIRED')) NOT VALID;

ALTER TABLE adaptive_policy_promotions
  DROP CONSTRAINT IF EXISTS adaptive_policy_promotions_environment_check;

ALTER TABLE adaptive_policy_promotions
  ADD CONSTRAINT adaptive_policy_promotions_environment_check
  CHECK (environment IN ('BACKTEST', 'LIVE')) NOT VALID;

ALTER TABLE published_adaptive_policies
  DROP CONSTRAINT IF EXISTS published_adaptive_policies_environment_check;

ALTER TABLE published_adaptive_policies
  ADD CONSTRAINT published_adaptive_policies_environment_check
  CHECK (environment IN ('BACKTEST', 'LIVE')) NOT VALID;

COMMIT;