BEGIN;

ALTER TABLE intent_reservations
  ADD COLUMN IF NOT EXISTS intent_payload JSONB,
  ADD COLUMN IF NOT EXISTS take_profit_order_id TEXT,
  ADD COLUMN IF NOT EXISTS protective_stop_order_id TEXT,
  ADD COLUMN IF NOT EXISTS take_profit_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS protective_stop_acknowledged BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE intent_reservations
  ADD CONSTRAINT intent_reservations_payload_identity_check
  CHECK (intent_payload IS NULL OR intent_payload->>'intentId' = intent_id::TEXT)
  NOT VALID;

UPDATE intent_reservations
SET state = 'BROKER_ACKNOWLEDGED', updated_at = NOW()
WHERE state = 'ACKNOWLEDGED';

ALTER TABLE intent_reservations
  DROP CONSTRAINT IF EXISTS intent_reservations_state_check;

ALTER TABLE intent_reservations
  ADD CONSTRAINT intent_reservations_state_check
  CHECK (state IN (
    'RESERVED',
    'SUBMITTING',
    'UNKNOWN',
    'RECONCILING',
    'BROKER_ACKNOWLEDGED',
    'WORKING',
    'PARTIALLY_FILLED',
    'FILLED',
    'EXIT_PROTECTION_CONFIRMED',
    'CLOSED',
    'CANCELLED',
    'REJECTED',
    'UNRESOLVED'
  )) NOT VALID;

ALTER TABLE intent_reservations
  VALIDATE CONSTRAINT intent_reservations_state_check;

COMMIT;