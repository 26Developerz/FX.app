ALTER TABLE "broker_executions" ADD COLUMN IF NOT EXISTS "gross_pips" real;--> statement-breakpoint
ALTER TABLE "broker_executions" ADD COLUMN IF NOT EXISTS "exit_reason" text;--> statement-breakpoint
ALTER TABLE "broker_executions" ADD COLUMN IF NOT EXISTS "pattern_document_id" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "broker_executions_pattern_document_idx" ON "broker_executions" USING btree ("pattern_document_id");