ALTER TABLE trading_sessions ADD COLUMN IF NOT EXISTS selected_pairs JSONB;
ALTER TABLE trading_sessions ADD COLUMN IF NOT EXISTS pairs_selected_at TIMESTAMP WITH TIME ZONE;
