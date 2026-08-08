BEGIN;

ALTER TABLE broker_credentials
  DROP COLUMN IF EXISTS environment;

DROP TYPE IF EXISTS environment_enum;

ALTER TABLE opportunity_outcomes
  ADD COLUMN IF NOT EXISTS experience_source VARCHAR(12),
  ADD COLUMN IF NOT EXISTS executed BOOLEAN,
  ADD COLUMN IF NOT EXISTS actual_execution BOOLEAN,
  ADD COLUMN IF NOT EXISTS live_authority DOUBLE PRECISION;

ALTER TABLE opportunity_outcomes
  ADD CONSTRAINT opportunity_outcomes_experience_check CHECK (
    experience_source IS NULL OR (
      experience_source IN ('BACKTEST', 'LIVE') AND
      executed IS NOT NULL AND
      actual_execution IS NOT NULL AND
      (live_authority IS NULL OR (live_authority >= 0 AND live_authority <= 1)) AND
      (experience_source = 'LIVE' OR live_authority IS NULL) AND
      (NOT actual_execution OR (experience_source = 'LIVE' AND executed))
    )
  ) NOT VALID;

COMMIT;