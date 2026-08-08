import { PGlite } from '@electric-sql/pglite';
import postgres from 'postgres';
import { fileURLToPath } from 'node:url';
import { loadScriptEnvironment } from '../config/load-script-environment.js';

export const AUTH_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "user" (
    "id" text PRIMARY KEY NOT NULL,
    "name" text NOT NULL,
    "email" text NOT NULL,
    "email_verified" boolean DEFAULT false NOT NULL,
    "image" text,
    "created_at" timestamp DEFAULT now() NOT NULL,
    "updated_at" timestamp DEFAULT now() NOT NULL,
    CONSTRAINT "user_email_unique" UNIQUE("email")
  )`,
  `CREATE TABLE IF NOT EXISTS "account" (
    "id" text PRIMARY KEY NOT NULL,
    "account_id" text NOT NULL,
    "provider_id" text NOT NULL,
    "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
    "access_token" text,
    "refresh_token" text,
    "id_token" text,
    "access_token_expires_at" timestamp,
    "refresh_token_expires_at" timestamp,
    "scope" text,
    "password" text,
    "created_at" timestamp DEFAULT now() NOT NULL,
    "updated_at" timestamp NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "session" (
    "id" text PRIMARY KEY NOT NULL,
    "expires_at" timestamp NOT NULL,
    "token" text NOT NULL,
    "created_at" timestamp DEFAULT now() NOT NULL,
    "updated_at" timestamp NOT NULL,
    "ip_address" text,
    "user_agent" text,
    "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
    CONSTRAINT "session_token_unique" UNIQUE("token")
  )`,
  `CREATE TABLE IF NOT EXISTS "verification" (
    "id" text PRIMARY KEY NOT NULL,
    "identifier" text NOT NULL,
    "value" text NOT NULL,
    "expires_at" timestamp NOT NULL,
    "created_at" timestamp DEFAULT now() NOT NULL,
    "updated_at" timestamp DEFAULT now() NOT NULL
  )`,
] as const;

export async function ensureAuthSchema(
  execute: (statement: string) => Promise<unknown>
): Promise<void> {
  for (const statement of AUTH_SCHEMA_STATEMENTS) await execute(statement);
}

async function run(): Promise<void> {
  loadScriptEnvironment();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    const client = postgres(databaseUrl, { max: 1 });
    try {
      await ensureAuthSchema((statement) => client.unsafe(statement));
    } finally {
      await client.end();
    }
    return;
  }

  const client = new PGlite(process.env.DATABASE_PATH?.trim() || './pglite-data');
  try {
    await ensureAuthSchema((statement) => client.exec(statement));
  } finally {
    await client.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}