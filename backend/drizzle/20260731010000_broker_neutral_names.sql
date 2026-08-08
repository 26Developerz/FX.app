DO $$
DECLARE
	legacy_table text;
BEGIN
	IF to_regclass('public.broker_credentials') IS NULL THEN
		SELECT columns.table_name
			INTO legacy_table
			FROM information_schema.columns AS columns
		 WHERE columns.table_schema = 'public'
			 AND columns.column_name IN (
				 'id',
				 'user_id',
				 'api_key',
				 'account_id',
				 'environment',
				 'is_active',
				 'created_at',
				 'updated_at'
			 )
		 GROUP BY columns.table_name
		HAVING count(DISTINCT columns.column_name) = 8
		 LIMIT 1;

		IF legacy_table IS NOT NULL THEN
			EXECUTE format('ALTER TABLE %I RENAME TO broker_credentials', legacy_table);
		END IF;
	END IF;
END $$;--> statement-breakpoint

DO $$
DECLARE
	constraint_name text;
BEGIN
	SELECT constraints.conname
		INTO constraint_name
		FROM pg_constraint AS constraints
		JOIN pg_class AS tables ON tables.oid = constraints.conrelid
	 WHERE tables.relname = 'broker_credentials'
		 AND constraints.contype = 'u'
		 AND constraints.conname <> 'broker_credentials_user_id_unique'
	 LIMIT 1;

	IF constraint_name IS NOT NULL THEN
		EXECUTE format(
			'ALTER TABLE broker_credentials RENAME CONSTRAINT %I TO broker_credentials_user_id_unique',
			constraint_name
		);
	END IF;

	SELECT constraints.conname
		INTO constraint_name
		FROM pg_constraint AS constraints
		JOIN pg_class AS tables ON tables.oid = constraints.conrelid
	 WHERE tables.relname = 'broker_credentials'
		 AND constraints.contype = 'f'
		 AND constraints.conname <> 'broker_credentials_user_id_user_id_fk'
	 LIMIT 1;

	IF constraint_name IS NOT NULL THEN
		EXECUTE format(
			'ALTER TABLE broker_credentials RENAME CONSTRAINT %I TO broker_credentials_user_id_user_id_fk',
			constraint_name
		);
	END IF;
END $$;--> statement-breakpoint

DO $$
DECLARE
	legacy_column text;
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		 WHERE table_schema = 'public'
			 AND table_name = 'trades'
			 AND column_name = 'broker_trade_id'
	) THEN
		SELECT columns.column_name
			INTO legacy_column
			FROM information_schema.columns AS columns
		 WHERE columns.table_schema = 'public'
			 AND columns.table_name = 'trades'
			 AND columns.column_name LIKE '%\_trade\_id' ESCAPE '\'
		 LIMIT 1;

		IF legacy_column IS NOT NULL THEN
			EXECUTE format(
				'ALTER TABLE trades RENAME COLUMN %I TO broker_trade_id',
				legacy_column
			);
		END IF;
	END IF;
END $$;--> statement-breakpoint

DO $$
BEGIN
	IF EXISTS (
		SELECT 1
			FROM pg_enum AS values
			JOIN pg_type AS types ON types.oid = values.enumtypid
		 WHERE types.typname = 'environment_enum'
			 AND values.enumlabel = 'practice'
	) AND NOT EXISTS (
		SELECT 1
			FROM pg_enum AS values
			JOIN pg_type AS types ON types.oid = values.enumtypid
		 WHERE types.typname = 'environment_enum'
			 AND values.enumlabel = 'paper'
	) THEN
		ALTER TYPE environment_enum RENAME VALUE 'practice' TO 'paper';
	END IF;
END $$;