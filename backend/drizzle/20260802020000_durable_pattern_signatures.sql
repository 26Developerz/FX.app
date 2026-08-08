CREATE TABLE "durable_pattern_signatures" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"symbol" varchar(12) NOT NULL,
	"through_timestamp_ms" bigint NOT NULL,
	"candle_count" integer NOT NULL,
	"signature" text NOT NULL,
	"regime" varchar(64) NOT NULL,
	"calculated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_durable_pattern_signatures_unique" ON "durable_pattern_signatures" USING btree ("symbol", "through_timestamp_ms" DESC);