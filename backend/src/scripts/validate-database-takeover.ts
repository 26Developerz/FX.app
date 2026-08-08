import { createHash } from 'node:crypto';
import { readdir, readlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import postgres from 'postgres';

export interface TableSnapshot {
  columnsHash: string;
  rowCount: number;
  rowsHash: string;
}

export interface DatabaseTakeoverSnapshot {
  tables: Readonly<Record<string, TableSnapshot>>;
  catalogHash: string;
  sequenceHash: string;
  activeLegacyIntentOwners: number;
  historicalLegacyIntentOwners: number;
  ownershipTransferAudits: number;
  activePaperSelectors: number;
}

export interface DatabaseTakeoverReport {
  ready: boolean;
  errors: readonly string[];
}

type QueryPort = {
  query<T extends Record<string, unknown>>(text: string): Promise<{ rows: T[] }>;
};

const TERMINAL_INTENT_STATES = ['CLOSED', 'CANCELLED', 'REJECTED', 'UNRESOLVED'];
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function hash(values: readonly string[]): string {
  const digest = createHash('sha256');
  for (const value of values) digest.update(value).update('\0');
  return digest.digest('hex');
}

function identifier(value: string): string {
  if (!IDENTIFIER.test(value)) throw new Error(`Unsafe database identifier: ${value}`);
  return `"${value}"`;
}

async function relationExists(db: QueryPort, relation: string): Promise<boolean> {
  const result = await db.query<{ present: boolean }>(
    `SELECT to_regclass('public.${relation}') IS NOT NULL AS present`
  );
  return result.rows[0]?.present === true;
}

async function count(db: QueryPort, statement: string): Promise<number> {
  const result = await db.query<{ count: string | number }>(statement);
  return Number(result.rows[0]?.count ?? 0);
}

export async function collectDatabaseTakeoverSnapshot(
  db: QueryPort
): Promise<DatabaseTakeoverSnapshot> {
  const tableRows = await db.query<{ table_name: string }>(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);
  const tables: Record<string, TableSnapshot> = {};
  let activePaperSelectors = 0;

  for (const { table_name: tableName } of tableRows.rows) {
    const quotedTable = identifier(tableName);
    const columnRows = await db.query<{
      column_name: string;
      ordinal_position: number;
      is_nullable: string;
      data_type: string;
      udt_name: string;
    }>(`
      SELECT column_name, ordinal_position, is_nullable, data_type, udt_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = '${tableName}'
      ORDER BY ordinal_position
    `);
    const rowRows = await db.query<{ row_json: string }>(
      `SELECT row_to_json(row_value)::text AS row_json FROM ${quotedTable} AS row_value`
    );
    tables[tableName] = {
      columnsHash: hash(columnRows.rows.map((column) => JSON.stringify(column))),
      rowCount: rowRows.rows.length,
      rowsHash: hash(rowRows.rows.map((row) => row.row_json).sort()),
    };

    for (const column of columnRows.rows) {
      if (!['mode', 'environment', 'status'].includes(column.column_name)) continue;
      activePaperSelectors += await count(
        db,
        `SELECT count(*) AS count FROM ${quotedTable} ` +
          `WHERE upper(COALESCE(${identifier(column.column_name)}::text, '')) LIKE '%PAPER%'`
      );
    }
  }

  const catalogRows = await db.query<{ object_definition: string }>(`
    SELECT object_definition FROM (
      SELECT 'constraint:' || c.conname || ':' || pg_get_constraintdef(c.oid) AS object_definition
      FROM pg_constraint c
      JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = 'public'
      UNION ALL
      SELECT 'index:' || indexname || ':' || indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
      UNION ALL
      SELECT 'trigger:' || t.tgname || ':' || pg_get_triggerdef(t.oid)
      FROM pg_trigger t
      JOIN pg_class r ON r.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE n.nspname = 'public' AND NOT t.tgisinternal
      UNION ALL
      SELECT 'routine:' || p.proname || ':' || pg_get_functiondef(p.oid)
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
      UNION ALL
      SELECT 'enum:' || t.typname || ':' || e.enumsortorder || ':' || e.enumlabel
      FROM pg_type t
      JOIN pg_enum e ON e.enumtypid = t.oid
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public'
    ) AS catalog_objects
    ORDER BY object_definition
  `);
  const sequenceRows = await db.query<{ sequence_name: string }>(`
    SELECT sequence_name
    FROM information_schema.sequences
    WHERE sequence_schema = 'public'
    ORDER BY sequence_name
  `);
  const sequenceStates: string[] = [];
  for (const { sequence_name: sequenceName } of sequenceRows.rows) {
    const state = await db.query<{ last_value: string | number; is_called: boolean }>(
      `SELECT last_value, is_called FROM ${identifier(sequenceName)}`
    );
    sequenceStates.push(`${sequenceName}:${JSON.stringify(state.rows[0])}`);
  }

  let activeLegacyIntentOwners = 0;
  let historicalLegacyIntentOwners = 0;
  if (await relationExists(db, 'intent_reservations')) {
    const terminalStates = TERMINAL_INTENT_STATES.map((state) => `'${state}'`).join(', ');
    activeLegacyIntentOwners = await count(db, `
      SELECT count(*) AS count FROM intent_reservations
      WHERE execution_owner_id = 'LEGACY_PAPER_EXECUTOR'
        AND state NOT IN (${terminalStates})
    `);
    historicalLegacyIntentOwners = await count(db, `
      SELECT count(*) AS count FROM intent_reservations
      WHERE execution_owner_id = 'LEGACY_PAPER_EXECUTOR'
        AND state IN (${terminalStates})
    `);
  }
  const ownershipTransferAudits = await relationExists(db, 'intent_ownership_transfers')
    ? await count(db, 'SELECT count(*) AS count FROM intent_ownership_transfers')
    : 0;

  return {
    tables,
    catalogHash: hash(catalogRows.rows.map((row) => row.object_definition)),
    sequenceHash: hash(sequenceStates),
    activeLegacyIntentOwners,
    historicalLegacyIntentOwners,
    ownershipTransferAudits,
    activePaperSelectors,
  };
}

export function assessDatabaseTakeover(
  source: DatabaseTakeoverSnapshot,
  target: DatabaseTakeoverSnapshot
): DatabaseTakeoverReport {
  const errors: string[] = [];
  const sourceTables = Object.keys(source.tables).sort();
  const targetTables = Object.keys(target.tables).sort();
  if (JSON.stringify(sourceTables) !== JSON.stringify(targetTables)) {
    errors.push('Source and target public table sets differ');
  }
  for (const table of sourceTables) {
    const sourceTable = source.tables[table];
    const targetTable = target.tables[table];
    if (!targetTable) continue;
    if (sourceTable.columnsHash !== targetTable.columnsHash) {
      errors.push(`${table}: column definitions differ`);
    }
    if (sourceTable.rowCount !== targetTable.rowCount) {
      errors.push(`${table}: row counts differ`);
    }
    if (sourceTable.rowsHash !== targetTable.rowsHash) {
      errors.push(`${table}: row contents differ`);
    }
  }
  if (source.catalogHash !== target.catalogHash) {
    errors.push('Constraints, indexes, triggers, functions, or enums differ');
  }
  if (source.sequenceHash !== target.sequenceHash) {
    errors.push('Sequence definitions or values differ');
  }
  if (source.activeLegacyIntentOwners !== 0 || target.activeLegacyIntentOwners !== 0) {
    errors.push('Active LEGACY_PAPER_EXECUTOR intent ownership remains');
  }
  if (source.activePaperSelectors !== 0 || target.activePaperSelectors !== 0) {
    errors.push('Active PAPER mode, environment, or status values remain');
  }
  if (source.historicalLegacyIntentOwners !== target.historicalLegacyIntentOwners) {
    errors.push('Historical terminal intent ownership lineage differs');
  }
  if (source.ownershipTransferAudits !== target.ownershipTransferAudits) {
    errors.push('Intent ownership transfer audit counts differ');
  }
  return { ready: errors.length === 0, errors: Object.freeze(errors) };
}

async function findExternalPGliteUsers(databasePath: string): Promise<number[]> {
  const users: number[] = [];
  for (const entry of await readdir('/proc', { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name) || Number(entry.name) === process.pid) {
      continue;
    }
    let descriptors: string[];
    try {
      descriptors = await readdir(`/proc/${entry.name}/fd`);
    } catch {
      continue;
    }
    for (const descriptor of descriptors) {
      try {
        const target = await readlink(`/proc/${entry.name}/fd/${descriptor}`);
        if (target === databasePath || target.startsWith(`${databasePath}/`)) {
          users.push(Number(entry.name));
          break;
        }
      } catch {
        // The process or descriptor may disappear during inspection.
      }
    }
  }
  return users;
}

async function main(): Promise<void> {
  const databasePath = process.env.DATABASE_PATH?.trim() ||
    '/opt/samsonmutuafx/backend/pglite-data';
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error('DATABASE_URL is required for the PostgreSQL target');
  if (process.env.IBKR_TRADING_ENABLED !== 'false') {
    throw new Error('IBKR_TRADING_ENABLED=false is required for takeover validation');
  }
  const users = await findExternalPGliteUsers(databasePath);
  if (users.length > 0) {
    throw new Error(`PGlite must be offline; active process IDs: ${users.join(', ')}`);
  }

  const sourceClient = new PGlite(databasePath);
  const targetClient = postgres(databaseUrl, { max: 1 });
  try {
    const source = await collectDatabaseTakeoverSnapshot(sourceClient);
    const target = await targetClient.begin(async (transaction) => {
      await transaction`SET TRANSACTION READ ONLY`;
      return collectDatabaseTakeoverSnapshot({
        async query<T extends Record<string, unknown>>(text: string) {
          const rows = await transaction.unsafe(text);
          return { rows: rows as unknown as T[] };
        },
      });
    });
    const report = assessDatabaseTakeover(source, target);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ready) process.exitCode = 2;
  } finally {
    await sourceClient.close();
    await targetClient.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}