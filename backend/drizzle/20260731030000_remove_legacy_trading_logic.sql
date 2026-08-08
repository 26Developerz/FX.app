DROP TABLE IF EXISTS "execution_metrics" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "broker_order_intents" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "trading_sessions" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "session_metrics" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "symbol_metrics" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "signal_history" CASCADE;--> statement-breakpoint
ALTER TABLE IF EXISTS "trades" DROP COLUMN IF EXISTS "signal_history_id";--> statement-breakpoint
ALTER TABLE IF EXISTS "trades" DROP COLUMN IF EXISTS "stop_loss";--> statement-breakpoint
ALTER TABLE IF EXISTS "trades" DROP COLUMN IF EXISTS "take_profit";--> statement-breakpoint
ALTER TABLE IF EXISTS "trades" DROP COLUMN IF EXISTS "trailing_stop_distance";--> statement-breakpoint
ALTER TABLE IF EXISTS "broker_executions" DROP COLUMN IF EXISTS "parent_order_id";--> statement-breakpoint
DROP TYPE IF EXISTS "signal_direction_enum" CASCADE;--> statement-breakpoint
DROP TYPE IF EXISTS "market_session_enum" CASCADE;
