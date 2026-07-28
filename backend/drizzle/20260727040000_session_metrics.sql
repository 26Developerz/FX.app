CREATE TYPE "public"."market_session_enum" AS ENUM('LONDON', 'NEW_YORK');--> statement-breakpoint
ALTER TABLE "signal_history" ADD COLUMN "session" "market_session_enum";--> statement-breakpoint
UPDATE "signal_history"
SET "session" = CASE
	WHEN EXTRACT(HOUR FROM "timestamp" AT TIME ZONE 'UTC') >= 12
		AND EXTRACT(HOUR FROM "timestamp" AT TIME ZONE 'UTC') < 21
	THEN 'NEW_YORK'::"market_session_enum"
	ELSE 'LONDON'::"market_session_enum"
END;--> statement-breakpoint
ALTER TABLE "signal_history" ALTER COLUMN "session" SET NOT NULL;--> statement-breakpoint
CREATE TABLE "session_metrics" (
	"symbol" text NOT NULL,
	"session" "market_session_enum" NOT NULL,
	"total_signals" integer DEFAULT 0 NOT NULL,
	"win_rate" real DEFAULT 0 NOT NULL,
	"consecutive_losses" integer DEFAULT 0 NOT NULL,
	"last_updated" timestamp with time zone,
	CONSTRAINT "session_metrics_symbol_session_pk" PRIMARY KEY("symbol","session")
);
