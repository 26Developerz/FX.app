import { randomUUID } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import type { MarketFeatureSnapshot, RankedCandidate } from './multi-opportunity-scanner.js';
import { MARKET_STATE_EMBEDDING_VERSION } from './market-state-features.js';
import { MARKET_STATE_PREDICTION_VERSION } from './market-state-memory-predictor.js';

function payload(value: unknown): Readonly<Record<string, unknown>> {
  return JSON.parse(JSON.stringify(value)) as Readonly<Record<string, unknown>>;
}

export function buildOpportunityKey(entry: RankedCandidate): string {
  const candidate = entry.candidate;
  return [
    candidate.pair,
    candidate.side,
    candidate.setupType,
    candidate.zoneId ?? 'NO_ZONE',
    candidate.strategyVersion,
  ].join(':');
}

export interface LockedCandidateRisk {
  candidateId: string;
  pair: string;
  side: 'BUY' | 'SELL';
  recommendedRiskMultiplier: number;
}

export function parseLockedCandidateRisk(
  candidateId: string,
  pair: string,
  side: string,
  payload: Readonly<Record<string, unknown>>
): LockedCandidateRisk {
  const recommendedRiskMultiplier = payload.recommendedRiskMultiplier;
  const hardBlockReasons = payload.hardBlockReasons;
  const setupActivation = payload.setupActivation;
  if (
    (side !== 'BUY' && side !== 'SELL') ||
    typeof recommendedRiskMultiplier !== 'number' ||
    !Number.isFinite(recommendedRiskMultiplier) ||
    recommendedRiskMultiplier < 0 ||
    recommendedRiskMultiplier > 1 ||
    !Array.isArray(hardBlockReasons) ||
    hardBlockReasons.length > 0 ||
    (setupActivation !== 'ACTIVE' && setupActivation !== 'REDUCED_RISK')
  ) {
    throw new Error('Locked candidate risk payload is invalid.');
  }
  return Object.freeze({ candidateId, pair, side, recommendedRiskMultiplier });
}

export class DurableScannerLedger {
  constructor(private readonly db: App['db']) {}

  async persistScan(
    snapshot: MarketFeatureSnapshot,
    ranked: readonly RankedCandidate[],
    predictionReadMode: 'SHADOW' | 'ACTIVE' = 'SHADOW',
    source: 'BACKTEST' | 'LIVE' = 'BACKTEST'
  ): Promise<void> {
    const correlationId = randomUUID();
    await this.db.transaction(async (transaction) => {
      await transaction.insert(schema.scannerFeatureSnapshots).values({
        snapshotId: snapshot.snapshotId,
        strategyRunId: snapshot.strategyRunId,
        pair: snapshot.pair,
        marketEventTime: new Date(snapshot.marketEventTime),
        receivedAt: new Date(snapshot.receivedAt),
        calculatedAt: new Date(snapshot.calculatedAt),
        featureVersion: snapshot.featureVersion,
        configurationHash: snapshot.configurationHash,
        payload: payload(snapshot),
      });

      for (const entry of ranked) {
        const candidate = entry.candidate;
        await transaction.insert(schema.scannerCandidates).values({
          candidateId: candidate.candidateId,
          snapshotId: snapshot.snapshotId,
          strategyRunId: snapshot.strategyRunId,
          pair: candidate.pair,
          source,
          side: candidate.side,
          setupType: candidate.setupType,
          lifecycleState: candidate.lifecycleState,
          deterministicScore: String(candidate.deterministicScore),
          finalScore: String(entry.finalScore),
          detectedAt: new Date(candidate.detectedAt),
          expiresAt: new Date(candidate.expiresAt),
          payload: payload(candidate),
        });
        if (entry.marketStatePrediction) {
          const prediction = entry.marketStatePrediction;
          await transaction.insert(schema.scannerCandidatePredictions).values({
            predictionId: randomUUID(),
            candidateId: candidate.candidateId,
            modelVersion: MARKET_STATE_PREDICTION_VERSION,
            embeddingVersion: MARKET_STATE_EMBEDDING_VERSION,
            retrievalMode: prediction.retrievalMode,
            readMode: predictionReadMode,
            effectiveSampleSize: prediction.effectiveSampleSize,
            pTarget: prediction.pTarget,
            pStop: prediction.pStop,
            pProfitable: prediction.pProfitable,
            expectedNetR: prediction.expectedNetR,
            expectedMfeR: prediction.expectedMfeR,
            expectedMaeR: prediction.expectedMaeR,
            expectedHoldingMinutes: prediction.expectedHoldingMinutes,
            novelty: prediction.regimeNovelty,
            confidence: prediction.confidence,
            payload: payload(prediction),
            decidedAt: new Date(candidate.detectedAt),
          });
        }
        await transaction.insert(schema.scannerCandidateEvents).values({
          eventId: randomUUID(),
          candidateId: candidate.candidateId,
          state: candidate.lifecycleState,
          occurredAt: new Date(),
          correlationId,
          payload: {
            rank: entry.rank,
            status: entry.status,
            hardBlockReasons: candidate.hardBlockReasons,
          },
        });
        if (candidate.lifecycleState !== 'INVALIDATED') {
          await transaction.insert(schema.scannerCandidateEvents).values({
            eventId: randomUUID(),
            candidateId: candidate.candidateId,
            state: entry.status === 'ARM' ? 'ARMED' : 'WATCHING',
            occurredAt: new Date(),
            correlationId,
            payload: { finalScore: entry.finalScore },
          });
        }
      }
    });
  }

  async getLockedCandidateRisk(
    candidateId: string,
    now = new Date()
  ): Promise<LockedCandidateRisk | null> {
    const rows = await this.db
      .select({
        candidateId: schema.scannerCandidates.candidateId,
        pair: schema.scannerCandidates.pair,
        side: schema.scannerCandidates.side,
        payload: schema.scannerCandidates.payload,
      })
      .from(schema.scannerCandidates)
      .innerJoin(
        schema.scannerCandidateLocks,
        eq(schema.scannerCandidateLocks.candidateId, schema.scannerCandidates.candidateId)
      )
      .where(and(
        eq(schema.scannerCandidates.candidateId, candidateId),
        gt(schema.scannerCandidates.expiresAt, now),
        gt(schema.scannerCandidateLocks.expiresAt, now)
      ))
      .limit(1);
    const row = rows[0];
    return row
      ? parseLockedCandidateRisk(row.candidateId, row.pair, row.side, row.payload)
      : null;
  }

  async tryLock(entry: RankedCandidate, now = new Date()): Promise<boolean> {
    const candidate = entry.candidate;
    if (
      entry.status !== 'ARM' ||
      entry.finalScore < candidate.lockingScoreThreshold ||
      candidate.setupActivation === 'OBSERVE_ONLY' ||
      candidate.hardBlockReasons.length > 0 ||
      new Date(candidate.expiresAt) <= now
    ) return false;
    const opportunityKey = buildOpportunityKey(entry);
    return this.db.transaction(async (transaction) => {
      await transaction.delete(schema.scannerCandidateLocks)
        .where((table, operators) => operators.lte(table.expiresAt, now));
      const inserted = await transaction.insert(schema.scannerCandidateLocks).values({
        opportunityKey,
        candidateId: candidate.candidateId,
        lockedAt: now,
        expiresAt: new Date(candidate.expiresAt),
      }).onConflictDoNothing().returning({ candidateId: schema.scannerCandidateLocks.candidateId });
      if (inserted.length === 0) return false;
      await transaction.insert(schema.scannerCandidateEvents).values({
        eventId: randomUUID(),
        candidateId: candidate.candidateId,
        state: 'LOCKED',
        occurredAt: new Date(),
        correlationId: randomUUID(),
        payload: { opportunityKey, rank: entry.rank, finalScore: entry.finalScore },
      });
      return true;
    });
  }
}