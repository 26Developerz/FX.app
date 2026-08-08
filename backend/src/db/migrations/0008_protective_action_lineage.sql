BEGIN;

CREATE TABLE position_lots (
  position_lot_id UUID PRIMARY KEY,
  account_id TEXT NOT NULL,
  intent_id UUID NOT NULL,
  correlation_id UUID NOT NULL,
  entry_broker_order_id TEXT NOT NULL,
  entry_permanent_id TEXT,
  entry_execution_id TEXT NOT NULL UNIQUE,
  instrument VARCHAR(12) NOT NULL,
  quantity DOUBLE PRECISION NOT NULL CHECK (quantity > 0),
  opened_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, intent_id)
);

CREATE TABLE protective_actions (
  action_id UUID PRIMARY KEY,
  kind VARCHAR(12) NOT NULL CHECK (kind IN ('PROTECT', 'CANCEL', 'CLOSE')),
  position_lot_id UUID NOT NULL REFERENCES position_lots(position_lot_id),
  causation_id TEXT NOT NULL,
  correlation_id UUID NOT NULL,
  broker_order_id TEXT,
  permanent_id TEXT,
  requested_at TIMESTAMPTZ NOT NULL,
  acknowledged_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  state VARCHAR(20) NOT NULL CHECK (state IN (
    'REQUESTED', 'ACKNOWLEDGED', 'COMPLETED', 'UNKNOWN', 'RECONCILING', 'FAILED'
  )),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX protective_actions_broker_order_idx
  ON protective_actions (broker_order_id);
CREATE INDEX protective_actions_lot_time_idx
  ON protective_actions (position_lot_id, requested_at);
CREATE UNIQUE INDEX protective_actions_causal_action_idx
  ON protective_actions (kind, position_lot_id, causation_id);

CREATE TABLE realized_execution_outcomes (
  realized_outcome_id UUID PRIMARY KEY,
  position_lot_id UUID NOT NULL REFERENCES position_lots(position_lot_id),
  close_action_id UUID NOT NULL REFERENCES protective_actions(action_id),
  close_execution_id TEXT NOT NULL UNIQUE,
  commission DOUBLE PRECISION NOT NULL,
  commission_currency TEXT,
  realized_pnl DOUBLE PRECISION,
  completed_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;