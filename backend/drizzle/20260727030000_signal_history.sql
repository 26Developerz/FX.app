CREATE TYPE "public"."signal_direction_enum" AS ENUM('BUY', 'SELL');--> statement-breakpoint
CREATE TYPE "public"."signal_outcome_enum" AS ENUM('WIN', 'LOSS', 'PENDING');--> statement-breakpoint
CREATE TABLE "signal_history" (
	"id" text PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"timestamp" timestamp with time zone NOT NULL,
	"direction" "signal_direction_enum" NOT NULL,
	"entry_price" real NOT NULL,
	"stop_loss" real NOT NULL,
	"take_profit" real NOT NULL,
	"outcome" "signal_outcome_enum" DEFAULT 'PENDING' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "symbol_metrics" (
	"symbol" text PRIMARY KEY NOT NULL,
	"total_signals" integer DEFAULT 0 NOT NULL,
	"win_rate" real DEFAULT 0 NOT NULL,
	"consecutive_losses" integer DEFAULT 0 NOT NULL,
	"last_updated" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "signal_history_id" text;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_signal_history_id_unique" UNIQUE("signal_history_id");--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_signal_history_id_signal_history_id_fk" FOREIGN KEY ("signal_history_id") REFERENCES "public"."signal_history"("id") ON DELETE set null ON UPDATE no action;
