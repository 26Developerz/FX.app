CREATE TABLE "veto_candidate_snapshots" (
	"advice_id" varchar(64) PRIMARY KEY NOT NULL,
	"preview_id" varchar(64) NOT NULL,
	"symbol" varchar(12) NOT NULL,
	"direction" varchar(4) NOT NULL,
	"entry_price" numeric(12, 5) NOT NULL,
	"initial_stop_loss" numeric(12, 5) NOT NULL,
	"initial_take_profit" numeric(12, 5) NOT NULL,
	"entry_spread_pips" numeric(6, 2) NOT NULL,
	"chroma_veto_applied" boolean NOT NULL,
	"regime_signature" varchar(128) NOT NULL,
	"captured_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_veto_snapshots_lookup" ON "veto_candidate_snapshots" USING btree ("symbol", "captured_at" DESC);
--> statement-breakpoint
CREATE TABLE "historical_candles_durable" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"symbol" varchar(12) NOT NULL,
	"timestamp_ms" bigint NOT NULL,
	"open_price" numeric(12, 5) NOT NULL,
	"high_price" numeric(12, 5) NOT NULL,
	"low_price" numeric(12, 5) NOT NULL,
	"close_price" numeric(12, 5) NOT NULL,
	"volume" numeric(18, 2) NOT NULL,
	"inserted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_durable_candles_unique" ON "historical_candles_durable" USING btree ("symbol", "timestamp_ms" DESC);