BEGIN;

ALTER TABLE trading_environment_state
  ADD COLUMN IF NOT EXISTS live_authority NUMERIC(6,5) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS authority_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE trading_environment_state
  ALTER COLUMN live_authority TYPE NUMERIC(6,5)
  USING live_authority::NUMERIC(6,5);

ALTER TABLE trading_environment_state
  DROP CONSTRAINT IF EXISTS trading_environment_live_authority_check;

ALTER TABLE trading_environment_state
  ADD CONSTRAINT trading_environment_live_authority_check
  CHECK (
    live_authority >= 0 AND
    live_authority <= 1 AND
    (environment = 'LIVE' OR live_authority = 0)
  );

CREATE OR REPLACE FUNCTION prevent_live_environment_regression() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.live_boundary_crossed AND NEW.environment <> 'LIVE' THEN
    RAISE EXCEPTION 'LIVE environment cannot regress to BACKTEST';
  END IF;

  IF NEW.environment = 'LIVE' THEN
    IF OLD.environment <> 'LIVE' THEN
      NEW.live_authority := 0;
      NEW.authority_updated_at := NOW();
    ELSIF NEW.live_authority IS DISTINCT FROM OLD.live_authority THEN
      NEW.authority_updated_at := NOW();
    END IF;
    NEW.live_boundary_crossed := TRUE;
    NEW.first_entered_live_at := COALESCE(
      OLD.first_entered_live_at,
      NEW.first_entered_live_at,
      NOW()
    );
  ELSE
    NEW.live_authority := 0;
  END IF;

  NEW.updated_at := NOW();

  RETURN NEW;
END;
$$;

COMMIT;