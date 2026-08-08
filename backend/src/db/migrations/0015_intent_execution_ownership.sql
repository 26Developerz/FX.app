BEGIN;

ALTER TABLE intent_reservations
  ADD COLUMN IF NOT EXISTS execution_owner_id TEXT NOT NULL DEFAULT 'LEGACY_PAPER_EXECUTOR',
  ADD COLUMN IF NOT EXISTS previous_execution_owner_id TEXT,
  ADD COLUMN IF NOT EXISTS ownership_generation BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ownership_transferred_at TIMESTAMPTZ;

ALTER TABLE intent_reservations
  ADD CONSTRAINT intent_reservations_ownership_generation_check
  CHECK (ownership_generation >= 0) NOT VALID;

ALTER TABLE intent_reservations
  VALIDATE CONSTRAINT intent_reservations_ownership_generation_check;

CREATE INDEX IF NOT EXISTS intent_reservations_owner_state_idx
  ON intent_reservations (execution_owner_id, state, updated_at);

CREATE TABLE IF NOT EXISTS intent_ownership_transfers (
  transfer_id UUID PRIMARY KEY,
  account_id TEXT NOT NULL,
  mode VARCHAR(16) NOT NULL,
  intent_id UUID NOT NULL,
  previous_execution_owner_id TEXT NOT NULL,
  execution_owner_id TEXT NOT NULL,
  ownership_generation BIGINT NOT NULL,
  state_at_transfer VARCHAR(32) NOT NULL,
  intent_version_at_transfer INTEGER NOT NULL,
  transferred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT intent_ownership_transfers_identity_unique
    UNIQUE (account_id, mode, intent_id, ownership_generation),
  CONSTRAINT intent_ownership_transfers_generation_check
    CHECK (ownership_generation > 0)
);

COMMIT;