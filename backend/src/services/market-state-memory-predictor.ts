import { getPairFamilies, normalizeFxPair } from '../config/broker-symbol-wrapper.js';
import type { ChromaMemoryHub } from './chroma-memory-hub.js';
import {
  buildMarketStateEmbedding,
  MARKET_STATE_EMBEDDING_VERSION,
} from './market-state-features.js';
import type {
  MarketFeatureSnapshot,
  OpportunityCandidate,
} from './multi-opportunity-scanner.js';

export const MARKET_STATE_PREDICTION_VERSION = 'market-state-prediction-1.0.0';

export interface HistoricalEvidence {
  exactPairSamples: number;
  familySamples: number;
  effectiveSampleSize: number;
  pTarget: number;
  pStop: number;
  pProfitable: number;
  expectedNetR: number;
  expectedMfeR: number;
  expectedMaeR: number;
  expectedHoldingMinutes: number;
  similarityStrength: number;
  dispersion: number;
  regimeNovelty: number;
  confidence: number;
  memoryIds: readonly string[];
}

export interface MarketStatePrediction extends HistoricalEvidence {
  candidateId: string;
  opportunityScore: number;
  retrievalMode: 'EXACT_ONLY' | 'EXACT_AND_FAMILY' | 'NO_EVIDENCE';
}

interface WeightedMemory {
  id: string;
  weight: number;
  similarity: number;
  exact: boolean;
  metadata: Record<string, boolean | number | string>;
}

function clamp(value: number, minimum = 0, maximum = 1): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function finiteMetadata(metadata: Record<string, boolean | number | string>, key: string): number | null {
  const value = Number(metadata[key]);
  return Number.isFinite(value) ? value : null;
}

export function buildOpportunityEmbedding(
  snapshot: MarketFeatureSnapshot,
  candidate: OpportunityCandidate
): readonly number[] {
  return Object.freeze([
    ...buildMarketStateEmbedding(snapshot.marketState),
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
  ]);
}

export function aggregateMarketStateEvidence(input: {
  candidateId: string;
  exact: readonly WeightedMemory[];
  family: readonly WeightedMemory[];
}): MarketStatePrediction {
  const unique = new Map<string, WeightedMemory>();
  for (const memory of [...input.exact, ...input.family]) {
    const existing = unique.get(memory.id);
    if (!existing || existing.weight < memory.weight) unique.set(memory.id, memory);
  }
  const memories = [...unique.values()].sort((left, right) => right.weight - left.weight).slice(0, 100);
  const weightSum = memories.reduce((sum, memory) => sum + memory.weight, 0);
  const squaredWeightSum = memories.reduce((sum, memory) => sum + memory.weight ** 2, 0);
  const effectiveSampleSize = squaredWeightSum > 0 ? weightSum ** 2 / squaredWeightSum : 0;
  if (weightSum <= 0) {
    return Object.freeze({
      candidateId: input.candidateId,
      exactPairSamples: 0,
      familySamples: 0,
      effectiveSampleSize: 0,
      pTarget: 0.5,
      pStop: 0.5,
      pProfitable: 0.5,
      expectedNetR: 0,
      expectedMfeR: 0,
      expectedMaeR: 0,
      expectedHoldingMinutes: 0,
      similarityStrength: 0,
      dispersion: 1,
      regimeNovelty: 1,
      confidence: 0,
      memoryIds: Object.freeze([]),
      opportunityScore: 0,
      retrievalMode: 'NO_EVIDENCE',
    });
  }
  const weightedMean = (key: string): number => memories.reduce((sum, memory) =>
    sum + memory.weight * (finiteMetadata(memory.metadata, key) ?? 0), 0) / weightSum;
  const weightedProbability = (key: string): number => memories.reduce((sum, memory) =>
    sum + memory.weight * (memory.metadata[key] === true ? 1 : 0), 0) / weightSum;
  const expectedNetR = weightedMean('netR');
  const variance = memories.reduce((sum, memory) => {
    const netR = finiteMetadata(memory.metadata, 'netR') ?? 0;
    return sum + memory.weight * (netR - expectedNetR) ** 2;
  }, 0) / weightSum;
  const similarityStrength = memories.reduce((sum, memory) => sum + memory.weight * memory.similarity, 0) / weightSum;
  const confidence = clamp(Math.min(1, effectiveSampleSize / 30) * similarityStrength * (1 / (1 + Math.sqrt(variance))));
  const pTarget = weightedProbability('targetBeforeStop');
  const pStop = weightedProbability('stopBeforeTarget');
  const pProfitable = memories.reduce((sum, memory) =>
    sum + memory.weight * ((finiteMetadata(memory.metadata, 'netR') ?? 0) > 0 ? 1 : 0), 0) / weightSum;
  const opportunityScore = expectedNetR * confidence * (1 - 0.5 * (1 - similarityStrength));
  return Object.freeze({
    candidateId: input.candidateId,
    exactPairSamples: memories.filter((memory) => memory.exact).length,
    familySamples: memories.filter((memory) => !memory.exact).length,
    effectiveSampleSize,
    pTarget,
    pStop,
    pProfitable,
    expectedNetR,
    expectedMfeR: weightedMean('mfeR'),
    expectedMaeR: weightedMean('maeR'),
    expectedHoldingMinutes: weightedMean('holdingMinutes'),
    similarityStrength,
    dispersion: Math.sqrt(variance),
    regimeNovelty: clamp(1 - similarityStrength),
    confidence,
    memoryIds: Object.freeze(memories.map((memory) => memory.id)),
    opportunityScore,
    retrievalMode: input.family.length > 0 ? 'EXACT_AND_FAMILY' : 'EXACT_ONLY',
  });
}

export class MarketStateMemoryPredictor {
  constructor(
    private readonly memory: Pick<ChromaMemoryHub, 'queryFxExperiences'>,
    private readonly minimumExactEffectiveSamples = 30
  ) {}

  async assess(
    snapshot: MarketFeatureSnapshot,
    candidate: OpportunityCandidate
  ): Promise<MarketStatePrediction> {
    const pair = normalizeFxPair(candidate.pair);
    const embedding = buildOpportunityEmbedding(snapshot, candidate);
    const queryBase = {
      embedding,
      pair,
      setupType: candidate.setupType,
      featureVersion: snapshot.featureVersion,
      embeddingVersion: MARKET_STATE_EMBEDDING_VERSION,
      decisionTimeMs: new Date(candidate.detectedAt).getTime(),
      nResults: 100,
    } as const;
    const exactMatches = await this.memory.queryFxExperiences(queryBase);
    const toWeighted = (
      matches: Awaited<ReturnType<ChromaMemoryHub['queryFxExperiences']>>,
      exact: boolean,
      familyWeight = 1
    ): WeightedMemory[] => matches.flatMap((match) => {
      if (match.metadata.side !== candidate.side) return [];
      const sourceWeight = match.metadata.source === 'LIVE' ? 1 : 0.8;
      const weight = match.similarity * sourceWeight * familyWeight;
      return weight > 0 ? [{ id: match.id, metadata: match.metadata, similarity: match.similarity, weight, exact }] : [];
    });
    const exact = toWeighted(exactMatches, true);
    const exactAssessment = aggregateMarketStateEvidence({ candidateId: candidate.candidateId, exact, family: [] });
    if (exactAssessment.effectiveSampleSize >= this.minimumExactEffectiveSamples) return exactAssessment;
    const familyMatches = await Promise.all(getPairFamilies(pair).map((family) =>
      this.memory.queryFxExperiences({ ...queryBase, family })
    ));
    const family = familyMatches.flatMap((matches) => toWeighted(matches, false, 0.55));
    return aggregateMarketStateEvidence({ candidateId: candidate.candidateId, exact, family });
  }
}