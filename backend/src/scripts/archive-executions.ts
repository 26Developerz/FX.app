import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';
import postgres from 'postgres';
import { loadScriptEnvironment } from '../config/load-script-environment.js';
import dashboard from '../services/dashboard.js';

const ARCHIVE_COLUMNS = [
  'execution_id',
  'order_id',
  'permanent_id',
  'account',
  'instrument',
  'side',
  'quantity',
  'price',
  'commission',
  'commission_currency',
  'realized_pnl',
  'gross_pips',
  'exit_reason',
  'pattern_document_id',
  'liquidation',
  'broker_executed_at',
  'received_at',
  'updated_at',
] as const;

export function escapeCsv(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = value instanceof Date ? value.toISOString() : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function archiveOldExecutions(options: {
  databaseUrl?: string;
  archiveDirectory?: string;
  retentionDays?: number;
} = {}): Promise<{ filePath: string | null; rowCount: number }> {
  const databaseUrl = options.databaseUrl || process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error('DATABASE_URL is required for execution archives');
  const retentionDays = options.retentionDays ?? 90;
  if (!Number.isInteger(retentionDays) || retentionDays <= 0) {
    throw new Error('Archive retention days must be a positive integer');
  }
  const archiveDirectory = resolve(
    options.archiveDirectory || process.env.ARCHIVE_DIRECTORY?.trim() || './historical_archives'
  );
  const sql = postgres(databaseUrl, { max: 1 });

  try {
    const [{ exists }] = await sql<{ exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM "broker_executions"
        WHERE "received_at" < NOW() - (${retentionDays} * INTERVAL '1 day')
      ) AS "exists"
    `;
    if (!exists) {
      dashboard.logExecution('[Archive] No eligible broker executions found', 'INFO');
      return { filePath: null, rowCount: 0 };
    }

    await mkdir(archiveDirectory, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = join(
      archiveDirectory,
      `broker_executions_prior_${retentionDays}d_${timestamp}.csv.gz`
    );
    const temporaryFilePath = `${filePath}.${process.pid}.tmp`;
    const query = sql.unsafe<Record<string, unknown>[]>(`
      SELECT ${ARCHIVE_COLUMNS.map((column) => `"${column}"`).join(', ')}
      FROM "broker_executions"
      WHERE "received_at" < NOW() - (${retentionDays} * INTERVAL '1 day')
      ORDER BY "received_at" ASC
    `);
    let rowCount = 0;
    async function* csvLines(): AsyncGenerator<string> {
      yield `${ARCHIVE_COLUMNS.join(',')}\n`;
      for await (const rows of query.cursor(1000)) {
        for (const row of rows) {
          rowCount += 1;
          yield `${ARCHIVE_COLUMNS.map((column) => escapeCsv(row[column])).join(',')}\n`;
        }
      }
    }
    try {
      await pipeline(
        Readable.from(csvLines()),
        createGzip(),
        createWriteStream(temporaryFilePath, { mode: 0o600 })
      );
      await rename(temporaryFilePath, filePath);
    } catch (error) {
      await rm(temporaryFilePath, { force: true });
      throw error;
    }
    dashboard.logExecution(
      `[Archive] Wrote ${rowCount} retained execution rows to ${filePath}`,
      'SUCCESS'
    );
    return { filePath, rowCount };
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  loadScriptEnvironment();
  archiveOldExecutions().catch((error) => {
    dashboard.logExecution(
      `[Archive] ${error instanceof Error ? error.message : String(error)}`,
      'ERROR'
    );
    process.exitCode = 1;
  });
}