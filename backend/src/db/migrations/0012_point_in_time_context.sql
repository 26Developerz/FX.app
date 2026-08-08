BEGIN;

CREATE TABLE currency_macro_releases (
  release_id UUID PRIMARY KEY,
  currency VARCHAR(3) NOT NULL,
  source VARCHAR(64) NOT NULL,
  source_revision_id TEXT NOT NULL,
  observation_period VARCHAR(32) NOT NULL,
  first_known_at TIMESTAMPTZ NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, source_revision_id)
);
CREATE INDEX currency_macro_releases_asof_idx
  ON currency_macro_releases (currency, first_known_at);

CREATE TABLE economic_news_events (
  event_id UUID PRIMARY KEY,
  source VARCHAR(64) NOT NULL,
  source_event_id TEXT NOT NULL,
  currencies JSONB NOT NULL,
  event_time TIMESTAMPTZ NOT NULL,
  first_known_at TIMESTAMPTZ NOT NULL,
  sentiment DOUBLE PRECISION NOT NULL CHECK (sentiment BETWEEN -1 AND 1),
  hawkishness DOUBLE PRECISION NOT NULL CHECK (hawkishness BETWEEN -1 AND 1),
  inflation_concern DOUBLE PRECISION NOT NULL CHECK (inflation_concern BETWEEN 0 AND 1),
  growth_concern DOUBLE PRECISION NOT NULL CHECK (growth_concern BETWEEN 0 AND 1),
  risk_off_score DOUBLE PRECISION NOT NULL CHECK (risk_off_score BETWEEN 0 AND 1),
  novelty_score DOUBLE PRECISION NOT NULL CHECK (novelty_score BETWEEN 0 AND 1),
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, source_event_id)
);
CREATE INDEX economic_news_events_asof_idx
  ON economic_news_events (event_time, first_known_at);

COMMIT;