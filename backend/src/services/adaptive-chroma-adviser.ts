import { randomUUID } from 'node:crypto';
import type { AdaptiveVetoPolicy } from './adaptive-policy-engine.js';
import type {
  AdaptiveOpportunityMemoryMatch,
  ChromaMemoryHub,
} from './chroma-memory-hub.js';
import type {
  MarketFeatureSnapshot,
  OpportunityCandidate,
  SetupType,
} from './multi-opportunity-scanner.js';

export interface ChromaEvidenceRecord {
  memoryId: string;
  candidateId: string;
  similarity: number;
  setupType: string;
  pair: string;
  side: 'BUY' | 'SELL';
  featureVersion: string;
  strategyVersion: string;
  trendScoreBand: string;
  hourlyTrendDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  structureRegime: string;
  volatilityRegime?: string;
  session?: string;
  outcomeKnownAt: string;
  stopOut: boolean;
  netReturnR: number;
  actualOutcome: boolean;
  dataQuality: number;
  executionReliability: number;
}

export interface ChromaOpportunityAdvice {
  adviceId: string;
  candidateId: string;
  snapshotId: string;
  decision: 'VETO' | 'NEUTRAL' | 'REDUCE_SIZE' | 'INSUFFICIENT_EVIDENCE';
  confidence: number;
  effectiveSampleSize: number;
  estimatedSuccessProbability: number;
  estimatedStopOutProbability: number;
  expectedNetR: number;
  sizeMultiplier: number;
  scoreAdjustment: number;
  retrievedMemoryIds: readonly string[];
  chromaSnapshotId: string;
  retrievalPolicyVersion: string;
  calibrationVersion: string;
  createdAt: string;
  expiresAt: string;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function wilsonLowerBound(successes: number, trials: number): number {
  if (trials <= 0) return 0;
  const z = 1.96;
  const probability = successes / trials;
  const denominator = 1 + z ** 2 / trials;
  const center = probability + z ** 2 / (2 * trials);
  const margin = z * Math.sqrt((probability * (1 - probability) + z ** 2 / (4 * trials)) / trials);
  return clamp((center - margin) / denominator, 0, 1);
}

function ageWeight(outcomeKnownAt: string, now: Date, maximumMemoryAgeDays?: number): number {
  const ageDays = Math.max(0, (now.getTime() - new Date(outcomeKnownAt).getTime()) / 86_400_000);
  if (maximumMemoryAgeDays !== undefined && ageDays > maximumMemoryAgeDays) return 0;
  return Math.exp(-ageDays / 180);
}

export function aggregateChromaEvidence(input: {
  candidateId: string;
  snapshotId: string;
  setupType: string;
  pair: string;
  side: 'BUY' | 'SELL';
  featureVersion: string;
  strategyVersion: string;
  trendScoreBand: string;
  hourlyTrendDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  structureRegime: string;
  volatilityRegime?: string;
  session?: string;
  evidence: readonly ChromaEvidenceRecord[];
  policy: AdaptiveVetoPolicy;
  now?: Date;
  ttlMs?: number;
}): ChromaOpportunityAdvice {
  const now = input.now ?? new Date();
  const independent = new Map<string, ChromaEvidenceRecord>();
  for (const record of input.evidence) {
    if (
      record.setupType !== input.setupType ||
      record.side !== input.side ||
      record.featureVersion !== input.featureVersion ||
      record.strategyVersion !== input.strategyVersion ||
      record.trendScoreBand !== input.trendScoreBand ||
      record.hourlyTrendDirection !== input.hourlyTrendDirection ||
      record.structureRegime !== input.structureRegime ||
      new Date(record.outcomeKnownAt).getTime() >= now.getTime() ||
      record.similarity < input.policy.minimumSimilarity ||
      !Number.isFinite(record.netReturnR)
    ) continue;
    const existing = independent.get(record.candidateId);
    if (!existing || existing.similarity < record.similarity) independent.set(record.candidateId, record);
  }
  const weighted = [...independent.values()].flatMap((record) => {
    const recency = ageWeight(record.outcomeKnownAt, now, input.policy.maximumMemoryAgeDays);
    if (recency === 0) return [];
    const regimeCompatibility = input.volatilityRegime && record.volatilityRegime
      ? input.volatilityRegime === record.volatilityRegime ? 1 : 0.5
      : 0.75;
    const sessionCompatibility = input.session && record.session
      ? input.session === record.session ? 1 : 0.75
      : 0.85;
    const pairCompatibility = input.pair === record.pair ? 1 : 0.8;
    const outcomeWeight = record.actualOutcome ? 1 : 0.7;
    const weight = record.similarity * recency * regimeCompatibility * sessionCompatibility *
      pairCompatibility * clamp(record.dataQuality, 0, 1) *
      clamp(record.executionReliability, 0, 1) * outcomeWeight;
    return weight > 0 ? [{ record, weight }] : [];
  }).sort((left, right) => right.weight - left.weight).slice(0, 20);
  const weightSum = weighted.reduce((sum, entry) => sum + entry.weight, 0);
  const squaredWeightSum = weighted.reduce((sum, entry) => sum + entry.weight ** 2, 0);
  const effectiveSampleSize = squaredWeightSum > 0 ? weightSum ** 2 / squaredWeightSum : 0;
  const stopOutProbability = weightSum > 0
    ? weighted.reduce((sum, entry) => sum + (entry.record.stopOut ? entry.weight : 0), 0) / weightSum
    : 0;
  const expectedNetR = weightSum > 0
    ? weighted.reduce((sum, entry) => sum + entry.record.netReturnR * entry.weight, 0) / weightSum
    : 0;
  const stopConfidence = wilsonLowerBound(
    weighted.filter((entry) => entry.record.stopOut).length,
    weighted.length
  );
  const successConfidence = wilsonLowerBound(
    weighted.filter((entry) => !entry.record.stopOut && entry.record.netReturnR > 0).length,
    weighted.length
  );
  const enough = effectiveSampleSize + Number.EPSILON * 100 >= input.policy.minimumEffectiveSamples;
  const veto = enough && stopOutProbability >= input.policy.vetoStopOutProbability &&
    stopConfidence >= input.policy.vetoConfidence && expectedNetR < input.policy.minimumExpectedNetR;
  const reduce = enough && !veto && stopOutProbability >= input.policy.reduceSizeStopOutProbability &&
    stopConfidence >= input.policy.reduceSizeConfidence;
  const decision = !enough ? 'INSUFFICIENT_EVIDENCE' : veto ? 'VETO' : reduce ? 'REDUCE_SIZE' : 'NEUTRAL';
  const confidence = decision === 'VETO' || decision === 'REDUCE_SIZE'
    ? stopConfidence
    : successConfidence;
  const createdAt = now.toISOString();
  return Object.freeze({
    adviceId: randomUUID(),
    candidateId: input.candidateId,
    snapshotId: input.snapshotId,
    decision,
    confidence,
    effectiveSampleSize,
    estimatedSuccessProbability: 1 - stopOutProbability,
    estimatedStopOutProbability: stopOutProbability,
    expectedNetR,
    sizeMultiplier: decision === 'VETO' ? 0 : decision === 'REDUCE_SIZE' ? 0.5 : 1,
    scoreAdjustment: decision === 'VETO' ? -15
      : decision === 'REDUCE_SIZE' ? -7.5
        : decision === 'NEUTRAL' && expectedNetR > 0 ? clamp(expectedNetR * 2, 0, 5) : 0,
    retrievedMemoryIds: Object.freeze(weighted.map((entry) => entry.record.memoryId)),
    chromaSnapshotId: randomUUID(),
    retrievalPolicyVersion: 'adaptive-retrieval-1.0.0',
    calibrationVersion: 'wilson-95-1.0.0',
    createdAt,
    expiresAt: new Date(now.getTime() + (input.ttlMs ?? 30_000)).toISOString(),
  });
}

export class ChromaAdviceCache {
  private readonly advice = new Map<string, ChromaOpportunityAdvice>();

  set(value: ChromaOpportunityAdvice): void {
    this.advice.set(value.candidateId, Object.freeze({ ...value }));
  }

  get(candidateId: string, now = new Date()): ChromaOpportunityAdvice | null {
    const value = this.advice.get(candidateId);
    if (!value) return null;
    if (new Date(value.expiresAt) <= now) {
      this.advice.delete(candidateId);
      return null;
    }
    return value;
  }
}

export interface ChromaAdviceContext {
  pair: string;
  setupType: SetupType;
  side: 'BUY' | 'SELL';
  trendScoreBand: string;
  hourlyTrendDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  volatilityRegime: string;
  structureRegime: string;
  session: string;
  featureVersion: string;
  strategyVersion: string;
}

function contextKey(context: ChromaAdviceContext): string {
  return [
    context.pair,
    context.setupType,
    context.side,
    context.trendScoreBand,
    context.hourlyTrendDirection,
    context.volatilityRegime,
    context.structureRegime,
    context.session,
    context.featureVersion,
    context.strategyVersion,
  ].join(':');
}

export class ContextualChromaAdviceCache {
  private readonly advice = new Map<string, ChromaOpportunityAdvice>();

  set(context: ChromaAdviceContext, advice: ChromaOpportunityAdvice): void {
    this.advice.set(contextKey(context), Object.freeze({ ...advice }));
  }

  get(context: ChromaAdviceContext, now = new Date()): ChromaOpportunityAdvice | null {
    const key = contextKey(context);
    const advice = this.advice.get(key);
    if (!advice) return null;
    if (new Date(advice.expiresAt) <= now) {
      this.advice.delete(key);
      return null;
    }
    return advice;
  }
}

export function createAdaptiveOpportunityEmbedding(
  snapshot: MarketFeatureSnapshot,
  candidate: OpportunityCandidate
): readonly number[] {
  return Object.freeze([
    snapshot.trendEvidence.score / 100,
    snapshot.trendEvidence.hourlyPriceVsEma200,
    snapshot.trendEvidence.hourlyEma200SlopeAtr,
    snapshot.trendEvidence.fiveMinuteEmaDistanceAtr,
    snapshot.trendEvidence.fiveMinuteEmaSlope,
    snapshot.trendEvidence.structureDirection,
    snapshot.trendEvidence.momentumPersistence,
    candidate.structureScore,
    candidate.patternScore,
    candidate.triggerScore,
    candidate.volatilityScore,
    candidate.liquidityScore,
    candidate.rewardRiskScore,
    Math.min(snapshot.spreadPips / 5, 1),
    Math.min(snapshot.atrPips / 100, 1),
  ]);
}

function numberMetadata(metadata: Record<string, boolean | number | string>, key: string): number | null {
  const value = Number(metadata[key]);
  return Number.isFinite(value) ? value : null;
}

function evidenceFromMatch(match: AdaptiveOpportunityMemoryMatch): ChromaEvidenceRecord | null {
  const metadata = match.metadata;
  const requiredStrings = [
    'candidateId', 'setupType', 'pair', 'side', 'featureVersion', 'strategyVersion',
    'trendScoreBand', 'hourlyTrendDirection', 'structureRegime', 'outcomeKnownAt',
  ] as const;
  if (requiredStrings.some((key) => typeof metadata[key] !== 'string')) return null;
  const netReturnR = numberMetadata(metadata, 'netReturnR');
  const dataQuality = numberMetadata(metadata, 'dataQuality');
  const executionReliability = numberMetadata(metadata, 'executionReliability');
  if (netReturnR === null || dataQuality === null || executionReliability === null) return null;
  return {
    memoryId: match.id,
    candidateId: String(metadata.candidateId),
    similarity: match.similarity,
    setupType: String(metadata.setupType),
    pair: String(metadata.pair),
    side: metadata.side === 'SELL' ? 'SELL' : 'BUY',
    featureVersion: String(metadata.featureVersion),
    strategyVersion: String(metadata.strategyVersion),
    trendScoreBand: String(metadata.trendScoreBand),
    hourlyTrendDirection: metadata.hourlyTrendDirection === 'BEARISH'
      ? 'BEARISH'
      : metadata.hourlyTrendDirection === 'NEUTRAL' ? 'NEUTRAL' : 'BULLISH',
    structureRegime: String(metadata.structureRegime),
    ...(typeof metadata.volatilityRegime === 'string' ? { volatilityRegime: metadata.volatilityRegime } : {}),
    ...(typeof metadata.session === 'string' ? { session: metadata.session } : {}),
    outcomeKnownAt: String(metadata.outcomeKnownAt),
    stopOut: metadata.stopOut === true,
    netReturnR,
    actualOutcome: metadata.actualOutcome === true,
    dataQuality,
    executionReliability,
  };
}

export class AdaptiveChromaAdvicePrecomputer {
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly memory: Pick<ChromaMemoryHub, 'queryAdaptiveOpportunityEvidence'>,
    private readonly cache: ContextualChromaAdviceCache
  ) {}

  async refresh(input: {
    snapshot: MarketFeatureSnapshot;
    candidate: OpportunityCandidate;
    policy: AdaptiveVetoPolicy;
  }): Promise<boolean> {
    const context: ChromaAdviceContext = {
      pair: input.candidate.pair,
      setupType: input.candidate.setupType,
      side: input.candidate.side,
      trendScoreBand: input.snapshot.trendEvidence.regime,
      hourlyTrendDirection: input.snapshot.macroDirection,
      volatilityRegime: input.snapshot.volatilityRegime,
      structureRegime: input.snapshot.structure.regime,
      session: input.snapshot.session,
      featureVersion: input.snapshot.featureVersion,
      strategyVersion: input.candidate.strategyVersion,
    };
    const key = contextKey(context);
    if (this.inFlight.has(key)) return false;
    this.inFlight.add(key);
    try {
      const matches = await this.memory.queryAdaptiveOpportunityEvidence({
        embedding: createAdaptiveOpportunityEmbedding(input.snapshot, input.candidate),
        ...context,
        decisionTimeMs: new Date(input.snapshot.calculatedAt).getTime(),
        nResults: 100,
      });
      const evidence = matches.flatMap((match) => {
        const record = evidenceFromMatch(match);
        return record ? [record] : [];
      });
      const advice = aggregateChromaEvidence({
        candidateId: input.candidate.candidateId,
        snapshotId: input.snapshot.snapshotId,
        setupType: context.setupType,
        pair: context.pair,
        side: context.side,
        featureVersion: context.featureVersion,
        strategyVersion: context.strategyVersion,
        trendScoreBand: context.trendScoreBand,
        hourlyTrendDirection: context.hourlyTrendDirection,
        structureRegime: context.structureRegime,
        volatilityRegime: context.volatilityRegime,
        session: context.session,
        evidence,
        policy: input.policy,
      });
      this.cache.set(context, advice);
      return true;
    } finally {
      this.inFlight.delete(key);
    }
  }
}