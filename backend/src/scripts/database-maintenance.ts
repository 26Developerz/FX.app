import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { loadScriptEnvironment } from '../config/load-script-environment.js';
import dashboard from '../services/dashboard.js';

export const MAINTENANCE_TABLES = [
  'broker_executions',
  'broker_error_log',
  'trades',
] as const;

export async function runDatabaseMaintenance(
  databaseUrl = process.env.DATABASE_URL?.trim()
): Promise<void> {
  if (!databaseUrl) throw new Error('DATABASE_URL is required for database maintenance');
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    dashboard.logExecution('[Maintenance] Starting PostgreSQL VACUUM ANALYZE', 'INFO');
    for (const table of MAINTENANCE_TABLES) {
      await sql.unsafe(`VACUUM ANALYZE "${table}"`);
      dashboard.logExecution(`[Maintenance] Optimized ${table}`, 'INFO');
    }
    dashboard.logExecution('[Maintenance] PostgreSQL optimization complete', 'SUCCESS');
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  loadScriptEnvironment();
  runDatabaseMaintenance().catch((error) => {
    dashboard.logExecution(
      `[Maintenance] ${error instanceof Error ? error.message : String(error)}`,
      'ERROR'
    );
    process.exitCode = 1;
  });
}