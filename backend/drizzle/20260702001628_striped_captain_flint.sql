ALTER TABLE "trading_sessions" ADD COLUMN "selected_pairs" text;--> statement-breakpoint
ALTER TABLE "trading_sessions" ADD COLUMN "pairs_selected_at" timestamp with time zone;