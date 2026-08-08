import { createHash, randomUUID } from 'node:crypto';
import {
  analyzeInstitutionalMarketStructure,
  type MarketStructureAnalysis,
  type MarketStructureRegime,
} from './institutional-market-structure.js';
import {
  classifyPatternRegime,
  convertToHeikinAshi,
  type PatternRegime,
  type RawCandle,
} from './market-pattern-advisor.js';
import { TechnicalIndicatorEngine, type TrendAlignment } from './technical-indicator-engine.js';
import type { LearnedSetupPolicy } from './adaptive-policy-engine.js';
import type { ChromaOpportunityAdvice } from './adaptive-chroma-adviser.js';
import { decideOpportunity, mapChromaAction } from './setup-opportunity-decision.js';
import {
  buildMarketStateFeatures,
  type CurrencyMacroState,
  type MarketStateFeatures,
  type NewsContextFeatures,
} from './market-state-features.js';
import type { MarketStatePrediction } from './market-state-memory-predictor.js';

export type TrendRegime =
  | 'STRONG_BULLISH'
  | 'WEAK_BULLISH'
  | 'TRANSITION'
  | 'WEAK_BEARISH'
  | 'STRONG_BEARISH';

export interface TrendEvidence {
  score: number;
  regime: TrendRegime;
  hourlyPriceVsEma200: number;
  hourlyEma200SlopeAtr: number;
  fiveMinuteEmaDistanceAtr: number;
  fiveMinuteEmaSlope: number;
  structureDirection: number;
  momentumPersistence: number;
}

export type SetupType =
  | 'TREND_CONTINUATION'
  | 'SUPPORT_BOUNCE'
  | 'RESISTANCE_REJECTION'
  | 'BREAKOUT_IMMEDIATE'
  | 'BREAKOUT_PULLBACK'
  | 'FAILED_BREAKOUT_FADE'
  | 'TREND_PULLBACK'
  | 'VOLATILITY_EXPANSION';

export type CandidateLifecycleState =
  | 'DETECTED'
  | 'WATCHING'
  | 'ARMED'
  | 'LOCKED'
  | 'INTENT_CREATED'
  | 'EXPIRED'
  | 'INVALIDATED';

export interface PriceZone {
  zoneId: string;
  pair: string;
  type: 'SUPPORT' | 'RESISTANCE';
  lowerPrice: number;
  upperPrice: number;
  midpoint: number;
  sourceTimeframe: '5m' | '1h' | 'MULTI_TIMEFRAME';
  touchCount: number;
  rejectionCount: number;
  cleanBreakCount: number;
  widthAtr: number;
  ageBars: number;
  strengthScore: number;
  sources: readonly ('SWING_CLUSTER' | 'RECENT_RANGE_BOUNDARY' | 'HOURLY_OVERLAP')[];
}

export interface MarketFeatureSnapshot {
  snapshotId: string;
  strategyRunId: string;
  pair: string;
  marketEventTime: string;
  receivedAt: string;
  calculatedAt: string;
  bid: number;
  ask: number;
  midpoint: number;
  spreadPips: number;
  hourlyClose: number;
  hourlyEma200: number;
  hourlyEma200SlopeAtr: number;
  fiveMinuteEma9: number;
  fiveMinuteEma21: number;
  emaDistanceAtr: number;
  atrPips: number;
  macroDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  microDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  trendDirection: TrendAlignment;
  trendEvidence: TrendEvidence;
  heikinAshiPattern: PatternRegime;
  structure: MarketStructureAnalysis;
  session: 'ASIA' | 'LONDON' | 'NEW_YORK' | 'LONDON_NEW_YORK_OVERLAP' | 'OFF_HOURS';
  volatilityRegime: 'COMPRESSION' | 'NORMAL' | 'EXPANSION' | 'HIGH' | 'SHOCK';
  zones: readonly PriceZone[];
  marketState: MarketStateFeatures;
  featureVersion: string;
  featureHash: string;
  configurationHash: string;
}

export interface OpportunityCandidate {
  candidateId: string;
  strategyRunId: string;
  snapshotId: string;
  pair: string;
  side: 'BUY' | 'SELL';
  setupType: SetupType;
  detectedAt: string;
  expiresAt: string;
  requestedReferencePrice: number;
  currentEntryPrice: number;
  proposedSizeScale: number;
  proposedTargetScale: number;
  proposedStopScale: number;
  zoneId?: string;
  trendScore: number;
  structureScore: number;
  patternScore: number;
  triggerScore: number;
  volatilityScore: number;
  liquidityScore: number;
  rewardRiskScore: number;
  deterministicScore: number;
  atrPips: number;
  spreadPips: number;
  expectedRewardRisk: number;
  hardBlockReasons: readonly string[];
  advisoryWarnings: readonly string[];
  lifecycleState: CandidateLifecycleState;
  strategyVersion: string;
  featureVersion: string;
  configurationHash: string;
  appliedPolicyId?: string;
  detectionScoreThreshold: number;
  armingScoreThreshold: number;
  lockingScoreThreshold: number;
  recommendedRiskMultiplier: number;
  setupActivation: 'ACTIVE' | 'REDUCED_RISK' | 'OBSERVE_ONLY' | 'SUSPENDED';
  decisionReason: string;
  chromaAdviceId?: string;
  chromaScoreAdjustment: number;
}

export interface RankedCandidate {
  candidate: OpportunityCandidate;
  rank: number;
  chromaAdjustment: number;
  finalScore: number;
  portfolioPenalty: number;
  correlationPenalty: number;
  status: 'WATCH' | 'ARM' | 'REJECT';
  marketStatePrediction?: MarketStatePrediction;
}

export interface ScannerInput {
  pair: string;
  oneHourCloses: readonly number[];
  fiveMinuteCandles: readonly RawCandle[];
  bid: number;
  ask: number;
  marketEventTime: Date;
  receivedAt: Date;
  calculatedAt?: Date;
  maxSpreadPips?: number;
  candidateTtlMs?: number;
  currencyMacroStates?: Readonly<Record<string, CurrencyMacroState>>;
  newsContext?: NewsContextFeatures;
  liquidityActivity?: {
    spreadPercentile?: number;
    quoteActivityZ?: number;
    tickActivityZ?: number;
    priceChangeFrequencyZ?: number;
  };
  rawWindowRef?: string;
}

export const SCANNER_FEATURE_VERSION = 'multi-opportunity-features-2.0.0';
export const SCANNER_STRATEGY_VERSION = 'multi-opportunity-scanner-1.1.0';
const DEFAULT_TTL_MS = 5 * 60_000;
const SCORE_WEIGHTS: Record<SetupType, readonly number[]> = {
  TREND_CONTINUATION: [0.25, 0.15, 0.2, 0.15, 0.1, 0.05, 0.1],
  SUPPORT_BOUNCE: [0.15, 0.25, 0.2, 0.15, 0.05, 0.1, 0.1],
  RESISTANCE_REJECTION: [0.15, 0.25, 0.2, 0.15, 0.05, 0.1, 0.1],
  BREAKOUT_IMMEDIATE: [0.2, 0.2, 0.1, 0.25, 0.1, 0.1, 0.05],
  BREAKOUT_PULLBACK: [0.2, 0.25, 0.15, 0.15, 0.05, 0.1, 0.1],
  FAILED_BREAKOUT_FADE: [0.1, 0.25, 0.2, 0.2, 0.1, 0.1, 0.05],
  TREND_PULLBACK: [0.25, 0.2, 0.2, 0.15, 0.05, 0.05, 0.1],
  VOLATILITY_EXPANSION: [0.15, 0.15, 0.1, 0.2, 0.25, 0.1, 0.05],
};

function clamp(value: number, minimum = 0, maximum = 1): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function pipSize(pair: string): number {
  return pair.replace(/[^A-Z]/gi, '').toUpperCase().endsWith('JPY') ? 0.01 : 0.0001;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function hash(value: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;
}

function calculateAtr(candles: readonly RawCandle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  const window = candles.slice(-(period + 1));
  let total = 0;
  for (let index = 1; index < window.length; index += 1) {
    const current = window[index];
    const previous = window[index - 1];
    total += Math.max(
      current.high - current.low,
      Math.abs(current.high - previous.close),
      Math.abs(current.low - previous.close)
    );
  }
  return total / period;
}

function sessionAt(date: Date): MarketFeatureSnapshot['session'] {
  const hour = date.getUTCHours();
  if (hour >= 12 && hour < 16) return 'LONDON_NEW_YORK_OVERLAP';
  if (hour >= 7 && hour < 16) return 'LONDON';
  if (hour >= 12 && hour < 21) return 'NEW_YORK';
  if (hour < 9 || hour >= 22) return 'ASIA';
  return 'OFF_HOURS';
}

function patternSide(pattern: PatternRegime): 'BUY' | 'SELL' | null {
  if (pattern.includes('BULLISH')) return 'BUY';
  if (pattern.includes('BEARISH')) return 'SELL';
  return null;
}

function detectVolatility(candles: readonly RawCandle[], atr: number): MarketFeatureSnapshot['volatilityRegime'] {
  if (candles.length < 30 || atr <= 0) return 'NORMAL';
  const recent = candles.slice(-5).reduce((sum, candle) => sum + candle.high - candle.low, 0) / 5;
  const baseline = candles.slice(-30, -5).reduce((sum, candle) => sum + candle.high - candle.low, 0) / 25;
  const ratio = baseline > 0 ? recent / baseline : 1;
  const lastRangeAtr = (candles.at(-1)!.high - candles.at(-1)!.low) / atr;
  if (lastRangeAtr >= 3 || ratio >= 2.5) return 'SHOCK';
  if (ratio >= 1.75) return 'HIGH';
  if (ratio >= 1.25) return 'EXPANSION';
  if (ratio <= 0.65) return 'COMPRESSION';
  return 'NORMAL';
}

function trendRegime(score: number): TrendRegime {
  if (score >= 60) return 'STRONG_BULLISH';
  if (score >= 20) return 'WEAK_BULLISH';
  if (score > -20) return 'TRANSITION';
  if (score > -60) return 'WEAK_BEARISH';
  return 'STRONG_BEARISH';
}

export function calculateTrendEvidence(input: {
  hourlyClose: number;
  hourlyEma200: number;
  priorHourlyEma200: number;
  fiveMinuteEma9: number;
  priorFiveMinuteEma9: number;
  fiveMinuteEma21: number;
  atr: number;
  candles: readonly RawCandle[];
}): TrendEvidence {
  const normalize = (value: number) => clamp(value, -1, 1);
  const recent = input.candles.slice(-8);
  const signedMoves = recent.slice(1).map((candle, index) =>
    Math.sign(candle.close - recent[index].close));
  const momentumPersistence = signedMoves.length > 0
    ? signedMoves.reduce((sum, direction) => sum + direction, 0) / signedMoves.length
    : 0;
  const closes = recent.map((candle) => candle.close);
  const midpoint = Math.max(2, Math.floor(closes.length / 2));
  const earlier = closes.slice(0, midpoint);
  const later = closes.slice(midpoint);
  const earlierHigh = Math.max(...earlier);
  const earlierLow = Math.min(...earlier);
  const laterHigh = Math.max(...later);
  const laterLow = Math.min(...later);
  const structureDirection = laterHigh > earlierHigh && laterLow > earlierLow ? 1
    : laterHigh < earlierHigh && laterLow < earlierLow ? -1 : 0;
  const components = {
    hourlyPriceVsEma200: normalize((input.hourlyClose - input.hourlyEma200) / input.atr),
    hourlyEma200SlopeAtr: normalize((input.hourlyEma200 - input.priorHourlyEma200) / input.atr),
    fiveMinuteEmaDistanceAtr: normalize((input.fiveMinuteEma9 - input.fiveMinuteEma21) / input.atr),
    fiveMinuteEmaSlope: normalize((input.fiveMinuteEma9 - input.priorFiveMinuteEma9) / input.atr),
    structureDirection,
    momentumPersistence,
  };
  const score = clamp(
    components.hourlyPriceVsEma200 * 25 +
      components.hourlyEma200SlopeAtr * 20 +
      components.fiveMinuteEmaDistanceAtr * 20 +
      components.fiveMinuteEmaSlope * 10 +
      components.structureDirection * 15 +
      components.momentumPersistence * 10,
    -100,
    100
  );
  return Object.freeze({ score, regime: trendRegime(score), ...components });
}

export function detectPriceZones(input: {
  pair: string;
  candles: readonly RawCandle[];
  hourlyCloses: readonly number[];
  atr: number;
}): readonly PriceZone[] {
  if (input.candles.length < 15 || input.atr <= 0) return Object.freeze([]);
  const candles = input.candles.slice(-60);
  const tolerance = input.atr * 0.3;
  const pivots: { price: number; type: PriceZone['type']; age: number }[] = [];
  for (let index = 2; index < candles.length - 2; index += 1) {
    const candle = candles[index];
    const neighbors = candles.slice(index - 2, index + 3);
    if (candle.low === Math.min(...neighbors.map((entry) => entry.low))) {
      pivots.push({ price: candle.low, type: 'SUPPORT', age: candles.length - index });
    }
    if (candle.high === Math.max(...neighbors.map((entry) => entry.high))) {
      pivots.push({ price: candle.high, type: 'RESISTANCE', age: candles.length - index });
    }
  }
  const zones: PriceZone[] = [];
  for (const type of ['SUPPORT', 'RESISTANCE'] as const) {
    const remaining = pivots.filter((pivot) => pivot.type === type).sort((left, right) => left.price - right.price);
    while (remaining.length > 0) {
      const anchor = remaining.shift()!;
      const cluster = [anchor];
      for (let index = remaining.length - 1; index >= 0; index -= 1) {
        if (Math.abs(remaining[index].price - anchor.price) <= tolerance) cluster.push(...remaining.splice(index, 1));
      }
      if (cluster.length < 2) continue;
      const midpoint = cluster.reduce((sum, pivot) => sum + pivot.price, 0) / cluster.length;
      const lowerPrice = Math.min(...cluster.map((pivot) => pivot.price)) - tolerance / 2;
      const upperPrice = Math.max(...cluster.map((pivot) => pivot.price)) + tolerance / 2;
      const cleanBreakCount = candles.filter((candle) => type === 'SUPPORT' ? candle.close < lowerPrice : candle.close > upperPrice).length;
      const rejectionCount = candles.filter((candle) => type === 'SUPPORT'
        ? candle.low <= upperPrice && candle.close > upperPrice
        : candle.high >= lowerPrice && candle.close < lowerPrice).length;
      const hourlyOverlap = input.hourlyCloses.slice(-24).some((close) => close >= lowerPrice && close <= upperPrice);
      const touchValue = Math.min(cluster.length, 4) / 4;
      const overtestedPenalty = Math.max(0, cluster.length - 5) * 0.08;
      const strengthScore = clamp(touchValue * 0.45 + Math.min(rejectionCount, 3) / 3 * 0.3 + (hourlyOverlap ? 0.2 : 0) - cleanBreakCount * 0.12 - overtestedPenalty);
      zones.push(Object.freeze({
        zoneId: hash([input.pair, type, lowerPrice.toFixed(6), upperPrice.toFixed(6)]),
        pair: input.pair,
        type,
        lowerPrice,
        upperPrice,
        midpoint,
        sourceTimeframe: hourlyOverlap ? 'MULTI_TIMEFRAME' : '5m',
        touchCount: cluster.length,
        rejectionCount,
        cleanBreakCount,
        widthAtr: (upperPrice - lowerPrice) / input.atr,
        ageBars: Math.max(...cluster.map((pivot) => pivot.age)),
        strengthScore,
        sources: Object.freeze(hourlyOverlap
          ? ['SWING_CLUSTER', 'HOURLY_OVERLAP'] as const
          : ['SWING_CLUSTER'] as const),
      }));
    }
  }
  return Object.freeze(zones.sort((left, right) => right.strengthScore - left.strengthScore));
}

export function buildMarketFeatureSnapshot(input: ScannerInput): MarketFeatureSnapshot {
  const calculatedAt = input.calculatedAt ?? new Date();
  if (input.marketEventTime > input.receivedAt || input.receivedAt > calculatedAt) throw new Error('Scanner timestamps are out of order');
  if (input.oneHourCloses.length < 200 || input.fiveMinuteCandles.length < 21) throw new Error('Scanner hydration is incomplete');
  if (![input.bid, input.ask].every(Number.isFinite) || input.bid <= 0 || input.ask < input.bid) throw new Error('Scanner quote is invalid');
  const closes = input.fiveMinuteCandles.map((candle) => candle.close);
  const hourlyEma200 = TechnicalIndicatorEngine.calculateEMA(input.oneHourCloses, 200);
  const priorHourlyEma200 = TechnicalIndicatorEngine.calculateEMA(input.oneHourCloses.slice(0, -1), 200);
  const fiveMinuteEma9 = TechnicalIndicatorEngine.calculateEMA(closes, 9);
  const priorFiveMinuteEma9 = TechnicalIndicatorEngine.calculateEMA(closes.slice(0, -1), 9);
  const fiveMinuteEma21 = TechnicalIndicatorEngine.calculateEMA(closes, 21);
  const atr = calculateAtr(input.fiveMinuteCandles);
  const atrPips = atr / pipSize(input.pair);
  if (!Number.isFinite(atrPips) || atrPips <= 0) throw new Error('Scanner ATR is invalid');
  const hourlyClose = input.oneHourCloses.at(-1)!;
  const trendDirection = TechnicalIndicatorEngine.checkTrendAlignment(input.oneHourCloses, closes);
  const structure = analyzeInstitutionalMarketStructure(input.fiveMinuteCandles);
  const midpoint = (input.bid + input.ask) / 2;
  const trendEvidence = calculateTrendEvidence({
    hourlyClose,
    hourlyEma200,
    priorHourlyEma200,
    fiveMinuteEma9,
    priorFiveMinuteEma9,
    fiveMinuteEma21,
    atr,
    candles: input.fiveMinuteCandles,
  });
  const zones = detectPriceZones({ pair: input.pair, candles: input.fiveMinuteCandles, hourlyCloses: input.oneHourCloses, atr });
  const spreadPips = (input.ask - input.bid) / pipSize(input.pair);
  const marketState = buildMarketStateFeatures({
    pair: input.pair,
    detectedAt: calculatedAt,
    candles5m: input.fiveMinuteCandles,
    hourlyCloses: input.oneHourCloses,
    atr,
    spreadPips,
    zones,
    currencyStates: input.currencyMacroStates,
    news: input.newsContext,
    activity: input.liquidityActivity,
    rawWindowRef: input.rawWindowRef,
  });
  const configurationHash = hash({ featureVersion: SCANNER_FEATURE_VERSION, ema: [200, 9, 21], atr: 14, zoneToleranceAtr: 0.3, trendScore: '1.0.0', marketState: '1.0.0' });
  const featureHash = hash(marketState);
  return Object.freeze({
    snapshotId: randomUUID(),
    strategyRunId: randomUUID(),
    pair: input.pair,
    marketEventTime: input.marketEventTime.toISOString(),
    receivedAt: input.receivedAt.toISOString(),
    calculatedAt: calculatedAt.toISOString(),
    bid: input.bid,
    ask: input.ask,
    midpoint,
    spreadPips,
    hourlyClose,
    hourlyEma200,
    hourlyEma200SlopeAtr: priorHourlyEma200 > 0 ? (hourlyEma200 - priorHourlyEma200) / atr : 0,
    fiveMinuteEma9,
    fiveMinuteEma21,
    emaDistanceAtr: (fiveMinuteEma9 - fiveMinuteEma21) / atr,
    atrPips,
    macroDirection: hourlyClose > hourlyEma200 ? 'BULLISH' : hourlyClose < hourlyEma200 ? 'BEARISH' : 'NEUTRAL',
    microDirection: fiveMinuteEma9 > fiveMinuteEma21 ? 'BULLISH' : fiveMinuteEma9 < fiveMinuteEma21 ? 'BEARISH' : 'NEUTRAL',
    trendDirection,
    trendEvidence,
    heikinAshiPattern: classifyPatternRegime(convertToHeikinAshi(input.fiveMinuteCandles.slice(-10))),
    structure,
    session: sessionAt(input.marketEventTime),
    volatilityRegime: detectVolatility(input.fiveMinuteCandles, atr),
    zones,
    marketState,
    featureVersion: SCANNER_FEATURE_VERSION,
    featureHash,
    configurationHash,
  });
}

function scoreCandidate(
  setupType: SetupType,
  scores: readonly number[],
  policy?: LearnedSetupPolicy
): number {
  const learnedWeights = policy ? [
    policy.scoreWeights.trend,
    policy.scoreWeights.structure,
    policy.scoreWeights.pattern,
    policy.scoreWeights.trigger,
    policy.scoreWeights.volatility,
    policy.scoreWeights.liquidity,
    policy.scoreWeights.rewardRisk,
  ] : SCORE_WEIGHTS[setupType];
  return Number(scores.reduce((sum, score, index) => sum + clamp(score) * learnedWeights[index], 0).toFixed(6));
}

function nearestZone(snapshot: MarketFeatureSnapshot, type: PriceZone['type']): PriceZone | undefined {
  return snapshot.zones.filter((zone) => zone.type === type).sort((left, right) =>
    Math.abs(snapshot.midpoint - left.midpoint) - Math.abs(snapshot.midpoint - right.midpoint))[0];
}

function isNearZone(snapshot: MarketFeatureSnapshot, zone: PriceZone | undefined): boolean {
  if (!zone) return false;
  const atrPrice = snapshot.atrPips * pipSize(snapshot.pair);
  return snapshot.midpoint >= zone.lowerPrice - atrPrice * 0.25 && snapshot.midpoint <= zone.upperPrice + atrPrice * 0.25;
}

function createCandidate(snapshot: MarketFeatureSnapshot, setupType: SetupType, side: 'BUY' | 'SELL', options: {
  triggerScore: number;
  zone?: PriceZone;
  requiredTrend?: boolean;
  extraBlocks?: readonly string[];
  ttlMs: number;
  maxSpreadPips: number;
  policy?: LearnedSetupPolicy;
  chromaAdvice?: ChromaOpportunityAdvice | null;
}): OpportunityCandidate {
  const expectedRewardRisk = snapshot.structure.takeProfitScale * 2;
  const patternMatches = patternSide(snapshot.heikinAshiPattern) === side;
  const trendMatches = snapshot.trendDirection === (side === 'BUY' ? 'LONG_ONLY' : 'SHORT_ONLY');
  const hardBlockReasons = [
    ...(snapshot.spreadPips > options.maxSpreadPips ? ['SPREAD_LIMIT_EXCEEDED'] : []),
    ...(snapshot.volatilityRegime === 'SHOCK' ? ['VOLATILITY_SHOCK'] : []),
    ...(snapshot.structure.regime === 'INVALID_OHLC_DATA' || snapshot.structure.regime === 'INSUFFICIENT_DEPTH' ? ['INVALID_STRUCTURE'] : []),
    ...(snapshot.structure.regime === 'STRUCTURE:BREAKOUT_FADEOUT_EXHAUSTION' && setupType !== 'FAILED_BREAKOUT_FADE' ? ['STRUCTURAL_EXHAUSTION'] : []),
    ...(options.requiredTrend && !trendMatches ? ['TREND_CONFLICT'] : []),
    ...(options.zone && options.zone.strengthScore < 0.45 ? ['WEAK_PRICE_ZONE'] : []),
    ...(expectedRewardRisk < 1.5 ? ['INVALID_REWARD_RISK'] : []),
    ...(options.extraBlocks ?? []),
  ];
  const trendScore = trendMatches ? clamp(0.65 + Math.abs(snapshot.emaDistanceAtr) * 0.2) : 0.2;
  const structureScore = snapshot.structure.regime === 'STRUCTURE:BREAKOUT_PULLBACK_VALIDATED' ? 1
    : snapshot.structure.regime.includes('RETESTING') ? 0.85
      : snapshot.structure.regime === 'STRUCTURE:NORMAL_REGIME' ? 0.6 : 0;
  const patternEvidence = snapshot.marketState.candlePattern;
  const patternScore = patternMatches
    ? Math.max(0.6, patternEvidence.continuationScore)
    : setupType === 'FAILED_BREAKOUT_FADE' || setupType === 'SUPPORT_BOUNCE' || setupType === 'RESISTANCE_REJECTION'
      ? Math.max(patternEvidence.reversalScore, patternEvidence.exhaustionScore)
      : Math.max(0.1, 1 - patternEvidence.exhaustionScore - patternEvidence.indecisionScore * 0.5);
  const volatilityScore = snapshot.volatilityRegime === 'EXPANSION' ? 1
    : snapshot.volatilityRegime === 'NORMAL' ? 0.75
      : snapshot.volatilityRegime === 'COMPRESSION' ? 0.5
        : snapshot.volatilityRegime === 'HIGH' ? 0.35 : 0;
  const liquidityScore = clamp(1 - snapshot.spreadPips / options.maxSpreadPips);
  const rewardRiskScore = clamp(expectedRewardRisk / 3);
  const scores = [trendScore, structureScore, patternScore, options.triggerScore, volatilityScore, liquidityScore, rewardRiskScore];
  const deterministicScore = scoreCandidate(setupType, scores, options.policy);
  const detectionScoreThreshold = options.policy?.detectionScore ?? 0;
  const armingScoreThreshold = options.policy?.armingScore ?? 70;
  const lockingScoreThreshold = options.policy?.lockingScore ?? 70;
  const setupActivation = options.policy?.activation ?? 'ACTIVE';
  const hardSafetyPassed = hardBlockReasons.length === 0;
  const opportunityDecision = decideOpportunity({
    setupType,
    side,
    trendScore: snapshot.trendEvidence.score,
    deterministicScore: deterministicScore * 100,
    chromaAction: mapChromaAction(options.chromaAdvice ?? null),
    chromaConfidence: options.chromaAdvice?.confidence ?? 0,
    chromaExpectedNetR: options.chromaAdvice?.expectedNetR ?? 0,
    chromaEffectiveSamples: options.chromaAdvice?.effectiveSampleSize ?? 0,
    hardSafetyPassed,
  });
  const detectedAt = snapshot.calculatedAt;
  return Object.freeze({
    candidateId: randomUUID(),
    strategyRunId: snapshot.strategyRunId,
    snapshotId: snapshot.snapshotId,
    pair: snapshot.pair,
    side,
    setupType,
    detectedAt,
    expiresAt: new Date(new Date(detectedAt).getTime() + options.ttlMs).toISOString(),
    requestedReferencePrice: snapshot.midpoint,
    currentEntryPrice: side === 'BUY' ? snapshot.ask : snapshot.bid,
    proposedSizeScale: snapshot.structure.sizeScale,
    proposedTargetScale: snapshot.structure.takeProfitScale,
    proposedStopScale: snapshot.structure.stopScale,
    ...(options.zone ? { zoneId: options.zone.zoneId } : {}),
    trendScore: (side === 'BUY' ? snapshot.trendEvidence.score : -snapshot.trendEvidence.score) / 100,
    structureScore,
    patternScore,
    triggerScore: options.triggerScore,
    volatilityScore,
    liquidityScore,
    rewardRiskScore,
    deterministicScore,
    atrPips: snapshot.atrPips,
    spreadPips: snapshot.spreadPips,
    expectedRewardRisk,
    hardBlockReasons: Object.freeze(hardBlockReasons),
    advisoryWarnings: Object.freeze(patternMatches ? [] : ['HEIKIN_ASHI_DISAGREEMENT']),
    lifecycleState: hardBlockReasons.length > 0 || setupActivation === 'SUSPENDED' ||
      (!opportunityDecision.allowed && !opportunityDecision.watch)
      ? 'INVALIDATED'
      : opportunityDecision.allowed && deterministicScore * 100 >= armingScoreThreshold
        ? 'ARMED'
        : 'WATCHING',
    strategyVersion: SCANNER_STRATEGY_VERSION,
    featureVersion: snapshot.featureVersion,
    configurationHash: snapshot.configurationHash,
    ...(options.policy ? { appliedPolicyId: options.policy.policyId } : {}),
    detectionScoreThreshold,
    armingScoreThreshold,
    lockingScoreThreshold,
    recommendedRiskMultiplier: setupActivation === 'OBSERVE_ONLY' || setupActivation === 'SUSPENDED'
      ? 0
      : Math.min(options.policy?.economics.riskMultiplier ?? 1, opportunityDecision.riskMultiplier),
    setupActivation,
    decisionReason: opportunityDecision.reason,
    ...(options.chromaAdvice ? { chromaAdviceId: options.chromaAdvice.adviceId } : {}),
    chromaScoreAdjustment: clamp(options.chromaAdvice?.scoreAdjustment ?? 0, -15, 5),
  });
}

export function detectOpportunities(snapshot: MarketFeatureSnapshot, options: {
  maxSpreadPips?: number;
  candidateTtlMs?: number;
  resolvePolicy?: (setupType: SetupType, snapshot: MarketFeatureSnapshot) => LearnedSetupPolicy | null;
  resolveChromaAdvice?: (setupType: SetupType, side: 'BUY' | 'SELL', snapshot: MarketFeatureSnapshot) => ChromaOpportunityAdvice | null;
} = {}): readonly OpportunityCandidate[] {
  const maxSpreadPips = options.maxSpreadPips ?? 2;
  const ttlMs = options.candidateTtlMs ?? DEFAULT_TTL_MS;
  const trendSide = snapshot.trendDirection === 'LONG_ONLY' ? 'BUY' : snapshot.trendDirection === 'SHORT_ONLY' ? 'SELL' : null;
  const pattern = patternSide(snapshot.heikinAshiPattern);
  const support = nearestZone(snapshot, 'SUPPORT');
  const resistance = nearestZone(snapshot, 'RESISTANCE');
  const candidates: OpportunityCandidate[] = [];
  const policy = (setupType: SetupType) => options.resolvePolicy?.(setupType, snapshot) ?? undefined;
  const advice = (setupType: SetupType, side: 'BUY' | 'SELL') =>
    options.resolveChromaAdvice?.(setupType, side, snapshot) ?? undefined;
  if (trendSide) candidates.push(createCandidate(snapshot, 'TREND_CONTINUATION', trendSide, { triggerScore: 0.8, requiredTrend: true, ttlMs, maxSpreadPips, policy: policy('TREND_CONTINUATION') }));
  if (isNearZone(snapshot, support)) candidates.push(createCandidate(snapshot, 'SUPPORT_BOUNCE', 'BUY', { triggerScore: support!.rejectionCount > 0 ? 0.9 : 0.6, zone: support, ttlMs, maxSpreadPips, policy: policy('SUPPORT_BOUNCE') }));
  if (isNearZone(snapshot, resistance)) candidates.push(createCandidate(snapshot, 'RESISTANCE_REJECTION', 'SELL', { triggerScore: resistance!.rejectionCount > 0 ? 0.9 : 0.6, zone: resistance, ttlMs, maxSpreadPips, policy: policy('RESISTANCE_REJECTION') }));
  const latest = snapshot.midpoint;
  if (resistance && latest > resistance.upperPrice) candidates.push(createCandidate(snapshot, 'BREAKOUT_IMMEDIATE', 'BUY', { triggerScore: 0.85, zone: resistance, ttlMs, maxSpreadPips, policy: policy('BREAKOUT_IMMEDIATE') }));
  if (support && latest < support.lowerPrice) candidates.push(createCandidate(snapshot, 'BREAKOUT_IMMEDIATE', 'SELL', { triggerScore: 0.85, zone: support, ttlMs, maxSpreadPips, policy: policy('BREAKOUT_IMMEDIATE') }));
  if (snapshot.structure.regime === 'STRUCTURE:BREAKOUT_PULLBACK_VALIDATED' && trendSide) candidates.push(createCandidate(snapshot, 'BREAKOUT_PULLBACK', trendSide, { triggerScore: 1, ttlMs, maxSpreadPips, policy: policy('BREAKOUT_PULLBACK') }));
  if (snapshot.structure.regime === 'STRUCTURE:BREAKOUT_FADEOUT_EXHAUSTION' && pattern) candidates.push(createCandidate(snapshot, 'FAILED_BREAKOUT_FADE', pattern, { triggerScore: 0.7, ttlMs, maxSpreadPips, policy: policy('FAILED_BREAKOUT_FADE'), chromaAdvice: advice('FAILED_BREAKOUT_FADE', pattern) }));
  const macroSide = snapshot.macroDirection === 'BULLISH' ? 'BUY' : snapshot.macroDirection === 'BEARISH' ? 'SELL' : null;
  if (macroSide && ((macroSide === 'BUY' && isNearZone(snapshot, support)) || (macroSide === 'SELL' && isNearZone(snapshot, resistance)))) candidates.push(createCandidate(snapshot, 'TREND_PULLBACK', macroSide, { triggerScore: 0.75, zone: macroSide === 'BUY' ? support : resistance, ttlMs, maxSpreadPips, policy: policy('TREND_PULLBACK'), chromaAdvice: advice('TREND_PULLBACK', macroSide) }));
  if (snapshot.volatilityRegime === 'EXPANSION' && trendSide) candidates.push(createCandidate(snapshot, 'VOLATILITY_EXPANSION', trendSide, { triggerScore: 0.9, requiredTrend: true, ttlMs, maxSpreadPips, policy: policy('VOLATILITY_EXPANSION') }));
  return Object.freeze(candidates);
}

export function rankCandidates(
  candidates: readonly OpportunityCandidate[],
  penalties: Readonly<Record<string, number>> = {},
  predictions: ReadonlyMap<string, MarketStatePrediction> = new Map(),
  predictionMode: 'SHADOW' | 'ACTIVE' = 'SHADOW'
): readonly RankedCandidate[] {
  const ranked = candidates.map((candidate) => {
    const portfolioPenalty = clamp(penalties[candidate.pair] ?? 0, 0, 30);
    const chromaAdjustment = clamp(candidate.chromaScoreAdjustment, -15, 5);
    const prediction = predictions.get(candidate.candidateId);
    const predictionAdjustment = predictionMode === 'ACTIVE' && prediction
      ? clamp(prediction.opportunityScore * 20, -20, 10)
      : 0;
    const finalScore = Number(Math.max(
      0,
      candidate.deterministicScore * 100 + chromaAdjustment + predictionAdjustment - portfolioPenalty
    ).toFixed(4));
    return {
      candidate,
      rank: 0,
      chromaAdjustment,
      finalScore,
      portfolioPenalty,
      correlationPenalty: 0,
      status: candidate.hardBlockReasons.length > 0 ||
        candidate.lifecycleState === 'INVALIDATED' ||
        candidate.setupActivation === 'SUSPENDED' ||
        finalScore < candidate.detectionScoreThreshold
        ? 'REJECT' as const
        : candidate.lifecycleState === 'ARMED' && finalScore >= candidate.armingScoreThreshold
          ? 'ARM' as const
          : 'WATCH' as const,
          ...(prediction ? { marketStatePrediction: prediction } : {}),
    };
  }).sort((left, right) => right.finalScore - left.finalScore || left.candidate.candidateId.localeCompare(right.candidate.candidateId));
  return Object.freeze(ranked.map((candidate, index) => Object.freeze({ ...candidate, rank: index + 1 })));
}

export class AdvisoryOpportunityLockRegistry {
  private readonly locks = new Map<string, number>();

  tryLock(candidate: OpportunityCandidate, now = Date.now()): boolean {
    this.expire(now);
    if (candidate.hardBlockReasons.length > 0 || new Date(candidate.expiresAt).getTime() <= now) return false;
    const key = [candidate.pair, candidate.side, candidate.setupType, candidate.zoneId ?? 'NO_ZONE', candidate.strategyVersion].join(':');
    if (this.locks.has(key)) return false;
    this.locks.set(key, new Date(candidate.expiresAt).getTime());
    return true;
  }

  expire(now = Date.now()): void {
    for (const [key, expiresAt] of this.locks) if (expiresAt <= now) this.locks.delete(key);
  }
}

export function scanMarket(input: ScannerInput, options: {
  resolvePolicy?: (setupType: SetupType, snapshot: MarketFeatureSnapshot) => LearnedSetupPolicy | null;
  resolveChromaAdvice?: (setupType: SetupType, side: 'BUY' | 'SELL', snapshot: MarketFeatureSnapshot) => ChromaOpportunityAdvice | null;
} = {}): { snapshot: MarketFeatureSnapshot; candidates: readonly OpportunityCandidate[]; ranked: readonly RankedCandidate[] } {
  const snapshot = buildMarketFeatureSnapshot(input);
  const candidates = detectOpportunities(snapshot, { ...input, ...options });
  return Object.freeze({ snapshot, candidates, ranked: rankCandidates(candidates) });
}