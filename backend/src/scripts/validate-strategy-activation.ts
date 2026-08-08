import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { loadScriptEnvironment } from '../config/load-script-environment.js';
import { assessVmPressure, readVmPressure } from './check-vm-pressure.js';

export interface StrategyActivationReport {
  ready: boolean;
  pressureAllowed: boolean;
  missingRelations: readonly string[];
  environment: string | null;
  liveAuthority: number | null;
  errors: readonly string[];
}

const REQUIRED_RELATIONS = [
  'active_memory_catalog',
  'scanner_candidate_predictions',
  'scanner_candidate_outcomes',
  'currency_macro_releases',
  'economic_news_events',
  'strategy_backfill_checkpoints',
] as const;

export async function validateStrategyActivation(input: {
  databaseUrl?: string;
  pressurePath?: string;
} = {}): Promise<StrategyActivationReport> {
  const errors: string[] = [];
  const pressure = assessVmPressure(await readVmPressure(input.pressurePath));
  if (!pressure.allowLocalBacktest) errors.push(`VM pressure blocks activation: ${pressure.reasons.join(', ')}`);
  const databaseUrl = input.databaseUrl?.trim() || process.env.DATABASE_URL?.trim();
  if (!databaseUrl) return {
    ready: false,
    pressureAllowed: pressure.allowLocalBacktest,
    missingRelations: REQUIRED_RELATIONS,
    environment: null,
    liveAuthority: null,
    errors: Object.freeze([...errors, 'DATABASE_URL is required']),
  };
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const relationRows = await sql<{ name: string; present: boolean }[]>`
      SELECT name, to_regclass('public.' || name) IS NOT NULL AS present
      FROM unnest(${sql.array([...REQUIRED_RELATIONS])}::text[]) AS names(name)
    `;
    const missingRelations = relationRows.filter((row) => !row.present).map((row) => row.name);
    if (missingRelations.length > 0) errors.push(`Missing migrations: ${missingRelations.join(', ')}`);
    let environment: string | null = null;
    let liveAuthority: number | null = null;
    const runtimePresent = await sql<{ present: boolean }[]>`
      SELECT to_regclass('public.trading_environment_state') IS NOT NULL AS present
    `;
    if (runtimePresent[0]?.present) {
      const runtimeRows = await sql<{ environment: string; live_authority: string }[]>`
        SELECT environment, live_authority FROM trading_environment_state WHERE id = 1
      `;
      environment = runtimeRows[0]?.environment ?? null;
      liveAuthority = runtimeRows[0] ? Number(runtimeRows[0].live_authority) : null;
      if (environment !== 'BACKTEST' && environment !== 'LIVE') errors.push('Runtime environment is not BACKTEST or LIVE');
      if (liveAuthority === null || !Number.isFinite(liveAuthority) || liveAuthority < 0 || liveAuthority > 1) {
        errors.push('Runtime liveAuthority is invalid');
      }
    } else {
      errors.push('trading_environment_state is unavailable');
    }
    return {
      ready: errors.length === 0,
      pressureAllowed: pressure.allowLocalBacktest,
      missingRelations: Object.freeze(missingRelations),
      environment,
      liveAuthority,
      errors: Object.freeze(errors),
    };
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  loadScriptEnvironment();
  const report = await validateStrategyActivation();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ready) process.exitCode = 2;
}