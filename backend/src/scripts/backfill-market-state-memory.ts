import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { getPairFamilyMetadata, normalizeFxPair } from '../config/broker-symbol-wrapper.js';
import { loadScriptEnvironment } from '../config/load-script-environment.js';
import { ChromaMemoryHub } from '../services/chroma-memory-hub.js';
import { MARKET_STATE_EMBEDDING_VERSION } from '../services/market-state-features.js';
import { buildOpportunityEmbedding } from '../services/market-state-memory-predictor.js';
import type { MarketFeatureSnapshot, OpportunityCandidate } from '../services/multi-opportunity-scanner.js';
import { assessVmPressure, readVmPressure } from './check-vm-pressure.js';

const JOB_NAME = 'market-state-memory-v1';

export interface RepresentativeMemoryEvidence {
  novelty: number;
  confidence: number;
  netReturnR: number;
  maximumFavorableExcursionR: number;
  maximumAdverseExcursionR: number;
}

export function scoreRepresentativeMemory(evidence: RepresentativeMemoryEvidence): number {
  const novelty = Math.max(0, Math.min(1, evidence.novelty));
  const confidence = Math.max(0, Math.min(1, evidence.confidence));
  return novelty * 2 + confidence * 0.5 + Math.min(3, Math.abs(evidence.netReturnR)) +
    Math.min(2, Math.max(0, evidence.maximumFavorableExcursionR)) * 0.25 +
    Math.min(2, Math.abs(Math.min(0, evidence.maximumAdverseExcursionR))) * 0.25;
}

export function selectRepresentativeMemory(evidence: RepresentativeMemoryEvidence): boolean {
  return evidence.novelty >= 0.65 || Math.abs(evidence.netReturnR) >= 1 ||
    scoreRepresentativeMemory(evidence) >= 1.5;
}

interface BackfillRow {
  outcome_id: string;
  source: 'BACKTEST' | 'LIVE';
  net_return_r: number;
  maximum_favorable_excursion_r: number;
  maximum_adverse_excursion_r: number;
  holding_minutes: number;
  target_before_stop: boolean;
  stop_before_target: boolean;
  outcome_known_at: Date;
  created_at: Date;
  candidate_payload: OpportunityCandidate;
  snapshot_payload: MarketFeatureSnapshot;
  novelty: number | null;
  confidence: number | null;
}

export async function runMarketStateMemoryBackfill(input: {
  databaseUrl?: string;
  batchSize?: number;
  pressurePath?: string;
  memory?: Pick<ChromaMemoryHub, 'commitFxExperience' | 'hasFxExperience'>;
} = {}): Promise<number> {
  if (process.env.BACKFILL_WRITE_ENABLED !== 'true') {
    throw new Error('Backfill blocked: BACKFILL_WRITE_ENABLED=true is required');
  }
  const batchSize = input.batchSize ?? 500;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
    throw new Error('Backfill batch size must be between 1 and 500');
  }
  const assertPressure = async () => {
    const result = assessVmPressure(await readVmPressure(input.pressurePath));
    if (!result.allowLocalBacktest) {
      throw new Error(`Backfill blocked by VM pressure: ${result.reasons.join(', ')}`);
    }
  };
  await assertPressure();
  const databaseUrl = input.databaseUrl?.trim() || process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error('DATABASE_URL is required for memory backfill');
  const sql = postgres(databaseUrl, { max: 1 });
  const memory = input.memory ?? new ChromaMemoryHub();
  let processed = 0;
  try {
    const relationRows = await sql<{ present: boolean }[]>`
      SELECT to_regclass('public.strategy_backfill_checkpoints') IS NOT NULL AND
        to_regclass('public.scanner_candidate_outcomes') IS NOT NULL AND
        to_regclass('public.active_memory_catalog') IS NOT NULL AS present
    `;
    if (!relationRows[0]?.present) throw new Error('Backfill migrations 0010, 0011, and 0013 are required');
    await sql`
      INSERT INTO strategy_backfill_checkpoints (job_name, state)
      VALUES (${JOB_NAME}, 'READY') ON CONFLICT (job_name) DO NOTHING
    `;
    while (true) {
      await assertPressure();
      const checkpointRows = await sql<{
        last_created_at: Date | null;
        last_outcome_id: string | null;
      }[]>`
        SELECT last_created_at, last_outcome_id
        FROM strategy_backfill_checkpoints WHERE job_name = ${JOB_NAME}
      `;
      const checkpoint = checkpointRows[0];
      const rows = await sql<BackfillRow[]>`
        SELECT
          outcome.outcome_id,
          outcome.source,
          outcome.net_return_r,
          outcome.maximum_favorable_excursion_r,
          outcome.maximum_adverse_excursion_r,
          outcome.holding_minutes,
          outcome.target_before_stop,
          outcome.stop_before_target,
          outcome.outcome_known_at,
          outcome.created_at,
          candidate.payload AS candidate_payload,
          snapshot.payload AS snapshot_payload,
          prediction.novelty,
          prediction.confidence
        FROM scanner_candidate_outcomes outcome
        JOIN scanner_candidates candidate ON candidate.candidate_id = outcome.candidate_id
        JOIN scanner_feature_snapshots snapshot ON snapshot.snapshot_id = candidate.snapshot_id
        LEFT JOIN scanner_candidate_predictions prediction
          ON prediction.candidate_id = candidate.candidate_id
        WHERE outcome.index_state = 'PENDING'
          AND (${checkpoint?.last_created_at ?? null}::timestamptz IS NULL OR
            (outcome.created_at, outcome.outcome_id) >
            (${checkpoint?.last_created_at ?? null}::timestamptz, ${checkpoint?.last_outcome_id ?? null}::uuid))
        ORDER BY outcome.created_at, outcome.outcome_id
        LIMIT ${batchSize}
      `;
      if (rows.length === 0) {
        await sql`UPDATE strategy_backfill_checkpoints SET state = 'COMPLETED', updated_at = NOW()
          WHERE job_name = ${JOB_NAME}`;
        return processed;
      }
      for (const row of rows) {
        const evidence = {
          novelty: row.novelty ?? 1,
          confidence: row.confidence ?? 0,
          netReturnR: Number(row.net_return_r),
          maximumFavorableExcursionR: Number(row.maximum_favorable_excursion_r),
          maximumAdverseExcursionR: Number(row.maximum_adverse_excursion_r),
        };
        const selected = selectRepresentativeMemory(evidence);
        const candidate = row.candidate_payload;
        const snapshot = row.snapshot_payload;
        const pair = normalizeFxPair(candidate.pair);
        const informationValue = scoreRepresentativeMemory(evidence);
        if (selected) {
          const exists = await memory.hasFxExperience(
            snapshot.featureVersion,
            MARKET_STATE_EMBEDDING_VERSION,
            row.outcome_id
          );
          if (!exists) {
            const committed = await memory.commitFxExperience({
              id: row.outcome_id,
              document: JSON.stringify({
                candidateId: candidate.candidateId,
                setupType: candidate.setupType,
                label: row.target_before_stop ? 'TARGET_BEFORE_STOP' : 'STOP_BEFORE_TARGET',
              }),
              embedding: buildOpportunityEmbedding(snapshot, candidate),
              metadata: {
                experienceId: row.outcome_id,
                pair,
                setupType: candidate.setupType,
                side: candidate.side,
                trendRegime: snapshot.trendEvidence.regime,
                volatilityRegime: snapshot.volatilityRegime,
                structureRegime: snapshot.structure.regime,
                session: snapshot.session,
                source: row.source,
                strategyVersion: candidate.strategyVersion,
                featureVersion: snapshot.featureVersion,
                embeddingVersion: MARKET_STATE_EMBEDDING_VERSION,
                outcomeKnownAtMs: row.outcome_known_at.getTime(),
                netR: evidence.netReturnR,
                mfeR: evidence.maximumFavorableExcursionR,
                maeR: evidence.maximumAdverseExcursionR,
                holdingMinutes: Number(row.holding_minutes),
                targetBeforeStop: row.target_before_stop,
                stopBeforeTarget: row.stop_before_target,
                profitable: evidence.netReturnR > 0,
                actualExecution: false,
                informationValue,
                retrievalCount: 0,
                protectedMemory: false,
                ...getPairFamilyMetadata(pair),
              },
            });
            if (!committed) throw new Error('Chroma is unavailable for an authorized backfill');
          }
        }
        await sql.begin(async (transaction) => {
          if (selected) {
            await transaction`
              INSERT INTO active_memory_catalog (
                experience_id, scanner_outcome_id, chroma_id, pair, feature_version,
                embedding_version, information_value
              ) VALUES (
                ${row.outcome_id}, ${row.outcome_id}, ${row.outcome_id}, ${pair},
                ${snapshot.featureVersion}, ${MARKET_STATE_EMBEDDING_VERSION}, ${informationValue}
              ) ON CONFLICT (experience_id) DO NOTHING
            `;
          }
          await transaction`UPDATE scanner_candidate_outcomes SET
            index_state = ${selected ? 'INDEXED' : 'SKIPPED'}, indexed_at = NOW()
            WHERE outcome_id = ${row.outcome_id}`;
          await transaction`UPDATE strategy_backfill_checkpoints SET
            last_created_at = ${row.created_at}, last_outcome_id = ${row.outcome_id},
            processed_count = processed_count + 1, state = 'RUNNING', updated_at = NOW()
            WHERE job_name = ${JOB_NAME}`;
        });
        processed += 1;
      }
    }
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  loadScriptEnvironment();
  runMarketStateMemoryBackfill().then((processed) => {
    console.log(JSON.stringify({ processed }));
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}