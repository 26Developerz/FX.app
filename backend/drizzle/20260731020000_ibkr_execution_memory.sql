CREATE TABLE "broker_executions" (
	"execution_id" text PRIMARY KEY NOT NULL,
	"order_id" integer,
	"permanent_id" text,
	"account" text,
	"instrument" text NOT NULL,
	"side" text,
	"quantity" real NOT NULL,
	"price" real NOT NULL,
	"commission" real DEFAULT 0 NOT NULL,
	"commission_currency" text,
	"realized_pnl" real,
	"liquidation" boolean DEFAULT false NOT NULL,
	"broker_executed_at" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "broker_error_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" integer,
	"error_code" integer NOT NULL,
	"error_message" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "broker_executions_instrument_received_idx" ON "broker_executions" USING btree ("instrument","received_at");--> statement-breakpoint
CREATE INDEX "broker_error_log_code_occurred_idx" ON "broker_error_log" USING btree ("error_code","occurred_at");