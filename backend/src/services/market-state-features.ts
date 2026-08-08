import type { RawCandle } from './market-pattern-advisor.js';

export interface NormalizedCandle {
  bodyAtr: number;
  rangeAtr: number;
  upperWickAtr: number;
  lowerWickAtr: number;
  bodyToRange: number;
  upperWickToRange: number;
  lowerWickToRange: number;
  closeLocation: number;
  openLocation: number;
  direction: -1 | 0 | 1;
  gapAtr: number;
  rangePercentile: number;
  relativeToSupportAtr: number;
  relativeToResistanceAtr: number;
}

export interface CandleSequenceFeatures {
  window: number;
  rawSignature: readonly number[];
  bullishCount: number;
  bearishCount: number;
  consecutiveBullish: number;
  consecutiveBearish: number;
  averageBodyAtr: number;
  averageRangeAtr: number;
  rangeExpansion: number;
  rangeCompression: number;
  bodyExpansion: number;
  upperWickPressure: number;
  lowerWickPressure: number;
  closeLocationTrend: number;
  momentumPersistence: number;
  candleAcceleration: number;
  candleDeceleration: number;
  exhaustionScore: number;
  rejectionScore: number;
  indecisionScore: number;
  engulfingScore: number;
  compressionScore: number;
  breakoutCandleScore: number;
  failedBreakoutCandleScore: number;
}

export interface CandlePatternEvidence {
  continuationScore: number;
  reversalScore: number;
  exhaustionScore: number;
  indecisionScore: number;
  directionalBias: number;
}

export interface CandleLocationFeatures {
  nearestSupportAtr: number;
  nearestResistanceAtr: number;
  insideSupportZone: boolean;
  insideResistanceZone: boolean;
  supportPenetrationAtr: number;
  resistancePenetrationAtr: number;
  closeBackAboveSupport: boolean;
  closeBackBelowResistance: boolean;
  rejectionFromSupport: number;
  rejectionFromResistance: number;
  supportStrength: number;
  resistanceStrength: number;
}

export interface PullbackFeatures {
  impulseAtr: number;
  impulseBars: number;
  depthAtr: number;
  retracementFraction: number;
  pullbackBars: number;
  pullbackVelocity: number;
  rangeCompression: number;
  momentumDecay: number;
  distanceToZoneAtr: number;
  rejectionScore: number;
  resumptionScore: number;
}

export interface FadeoutFeatures {
  breakoutExcursionAtr: number;
  breakoutBodyScore: number;
  barsOutsideZone: number;
  followThroughScore: number;
  failureScore: number;
  closeBackInsideScore: number;
  reversalStrength: number;
  volatilityExpansion: number;
}

export interface CandleVolatilityFeatures {
  currentRangeAtr: number;
  meanRange5: number;
  meanRange15: number;
  meanRange30: number;
  rangeAcceleration: number;
  rangePercentile: number;
  bodyPercentile: number;
  wickPercentile: number;
  compressionRatio: number;
  expansionRatio: number;
}

export interface LiquidityActivityFeatures {
  spreadPips: number;
  spreadToAtr: number;
  spreadPercentile: number;
  quoteActivityZ: number | null;
  tickActivityZ: number | null;
  priceChangeFrequencyZ: number | null;
  liquidityStressScore: number;
  activityAvailable: boolean;
}

export interface CurrencyMacroState {
  inflationTrend: number;
  inflationSurprise: number;
  policyRate: number;
  rateMomentum: number;
  centralBankBias: number;
  growthTrend: number;
  growthSurprise: number;
  employmentTrend: number;
  wagePressure: number;
  yield2y: number;
  yield10y: number;
  economicSurprise: number;
  firstKnownAt: string;
}

export interface PairMacroFeatures {
  available: boolean;
  baseCurrency: string;
  quoteCurrency: string;
  inflationSurpriseDifferential: number;
  policyRateDifferential: number;
  centralBankBiasDifferential: number;
  growthSurpriseDifferential: number;
  yield2yDifferential: number;
  economicSurpriseDifferential: number;
  asOf: string | null;
}

export interface NewsContextFeatures {
  available: boolean;
  sentimentDifferential: number;
  hawkishnessDifferential: number;
  inflationConcern: number;
  growthConcern: number;
  riskOffScore: number;
  noveltyScore: number;
  newsVelocity: number;
  minutesSinceMaterialNews: number | null;
  eventIds: readonly string[];
  asOf: string | null;
}

export interface MarketStateFeatures {
  normalizedCandles: readonly NormalizedCandle[];
  candleWindows5m: Readonly<Record<'3' | '5' | '15' | '30', CandleSequenceFeatures>>;
  hourlyReturnWindows: Readonly<Record<'3' | '8' | '24', readonly number[]>>;
  candlePattern: CandlePatternEvidence;
  location: CandleLocationFeatures;
  pullback: PullbackFeatures;
  fadeout: FadeoutFeatures;
  volatility: CandleVolatilityFeatures;
  liquidity: LiquidityActivityFeatures;
  macro: PairMacroFeatures;
  news: NewsContextFeatures;
  rawWindowRef: string | null;
}

interface ZoneInput {
  type: 'SUPPORT' | 'RESISTANCE';
  lowerPrice: number;
  upperPrice: number;
  strengthScore: number;
}

function clamp(value: number, minimum = 0, maximum = 1): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function average(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function percentile(values: readonly number[], current: number): number {
  return values.length === 0 ? 0.5 : values.filter((value) => value <= current).length / values.length;
}

function slope(values: readonly number[]): number {
  return values.length < 2 ? 0 : (values.at(-1)! - values[0]) / (values.length - 1);
}

function consecutive(directions: readonly number[], target: -1 | 1): number {
  let count = 0;
  for (let index = directions.length - 1; index >= 0 && directions[index] === target; index -= 1) count += 1;
  return count;
}

function sequence(candles: readonly NormalizedCandle[], window: number): CandleSequenceFeatures {
  const recent = candles.slice(-window);
  const directions = recent.map((candle) => candle.direction);
  const bodies = recent.map((candle) => candle.bodyAtr);
  const ranges = recent.map((candle) => candle.rangeAtr);
  const closes = recent.map((candle) => candle.closeLocation);
  const half = Math.max(1, Math.floor(recent.length / 2));
  const earlierRange = average(ranges.slice(0, half));
  const laterRange = average(ranges.slice(half));
  const earlierBody = average(bodies.slice(0, half));
  const laterBody = average(bodies.slice(half));
  const signedMomentum = average(directions);
  const upperWickPressure = average(recent.map((candle) => candle.upperWickToRange));
  const lowerWickPressure = average(recent.map((candle) => candle.lowerWickToRange));
  const bodyDecay = earlierBody > 0 ? clamp(1 - laterBody / earlierBody) : 0;
  const compression = earlierRange > 0 ? clamp(1 - laterRange / earlierRange) : 0;
  const last = recent.at(-1)!;
  const previous = recent.at(-2);
  const engulfing = previous && last.direction !== 0 && last.direction === -previous.direction &&
    last.bodyAtr >= previous.bodyAtr ? clamp(last.bodyAtr / Math.max(previous.bodyAtr, Number.EPSILON) - 1) : 0;
  const rejection = clamp(Math.max(upperWickPressure, lowerWickPressure) * (1 + compression));
  const exhaustion = clamp(bodyDecay * 0.5 + Math.max(upperWickPressure, lowerWickPressure) * 0.5);
  const breakout = clamp(last.rangeAtr / Math.max(average(ranges), Number.EPSILON) - 0.5) *
    clamp(Math.abs(last.closeLocation - 0.5) * 2);
  const failedBreakout = clamp(breakout * rejection * (last.direction === Math.sign(signedMomentum) ? 0.5 : 1));
  const firstMomentum = average(directions.slice(0, half));
  const lastMomentum = average(directions.slice(half));
  return Object.freeze({
    window,
    rawSignature: Object.freeze(recent.flatMap((candle) => [
      candle.bodyAtr, candle.rangeAtr, candle.upperWickToRange,
      candle.lowerWickToRange, candle.closeLocation, candle.direction,
    ])),
    bullishCount: directions.filter((direction) => direction === 1).length,
    bearishCount: directions.filter((direction) => direction === -1).length,
    consecutiveBullish: consecutive(directions, 1),
    consecutiveBearish: consecutive(directions, -1),
    averageBodyAtr: average(bodies),
    averageRangeAtr: average(ranges),
    rangeExpansion: earlierRange > 0 ? laterRange / earlierRange - 1 : 0,
    rangeCompression: compression,
    bodyExpansion: earlierBody > 0 ? laterBody / earlierBody - 1 : 0,
    upperWickPressure,
    lowerWickPressure,
    closeLocationTrend: slope(closes),
    momentumPersistence: Math.abs(signedMomentum),
    candleAcceleration: Math.max(0, Math.abs(lastMomentum) - Math.abs(firstMomentum)),
    candleDeceleration: Math.max(0, Math.abs(firstMomentum) - Math.abs(lastMomentum)),
    exhaustionScore: exhaustion,
    rejectionScore: rejection,
    indecisionScore: average(recent.map((candle) => clamp(1 - candle.bodyToRange))),
    engulfingScore: engulfing,
    compressionScore: compression,
    breakoutCandleScore: breakout,
    failedBreakoutCandleScore: failedBreakout,
  });
}

function neutralMacro(pair: string): PairMacroFeatures {
  const compact = pair.replace(/[^A-Z]/gi, '').toUpperCase();
  return Object.freeze({
    available: false,
    baseCurrency: compact.slice(0, 3),
    quoteCurrency: compact.slice(3, 6),
    inflationSurpriseDifferential: 0,
    policyRateDifferential: 0,
    centralBankBiasDifferential: 0,
    growthSurpriseDifferential: 0,
    yield2yDifferential: 0,
    economicSurpriseDifferential: 0,
    asOf: null,
  });
}

export function calculatePairMacroFeatures(input: {
  pair: string;
  detectedAt: Date;
  currencyStates?: Readonly<Record<string, CurrencyMacroState>>;
}): PairMacroFeatures {
  const fallback = neutralMacro(input.pair);
  const base = input.currencyStates?.[fallback.baseCurrency];
  const quote = input.currencyStates?.[fallback.quoteCurrency];
  if (!base || !quote) return fallback;
  const decisionTime = input.detectedAt.getTime();
  if ([base.firstKnownAt, quote.firstKnownAt].some((value) => new Date(value).getTime() > decisionTime)) {
    throw new Error('Macro state was not known at candidate decision time');
  }
  return Object.freeze({
    available: true,
    baseCurrency: fallback.baseCurrency,
    quoteCurrency: fallback.quoteCurrency,
    inflationSurpriseDifferential: base.inflationSurprise - quote.inflationSurprise,
    policyRateDifferential: base.policyRate - quote.policyRate,
    centralBankBiasDifferential: base.centralBankBias - quote.centralBankBias,
    growthSurpriseDifferential: base.growthSurprise - quote.growthSurprise,
    yield2yDifferential: base.yield2y - quote.yield2y,
    economicSurpriseDifferential: base.economicSurprise - quote.economicSurprise,
    asOf: new Date(Math.max(new Date(base.firstKnownAt).getTime(), new Date(quote.firstKnownAt).getTime())).toISOString(),
  });
}

export function buildMarketStateFeatures(input: {
  pair: string;
  detectedAt: Date;
  candles5m: readonly RawCandle[];
  hourlyCloses: readonly number[];
  atr: number;
  spreadPips: number;
  zones: readonly ZoneInput[];
  currencyStates?: Readonly<Record<string, CurrencyMacroState>>;
  news?: NewsContextFeatures;
  activity?: Partial<Pick<LiquidityActivityFeatures, 'spreadPercentile' | 'quoteActivityZ' | 'tickActivityZ' | 'priceChangeFrequencyZ'>>;
  rawWindowRef?: string;
}): MarketStateFeatures {
  if (!Number.isFinite(input.atr) || input.atr <= 0) throw new Error('Market-state ATR must be positive');
  const support = input.zones.filter((zone) => zone.type === 'SUPPORT')
    .sort((left, right) => Math.abs(input.candles5m.at(-1)!.close - left.upperPrice) - Math.abs(input.candles5m.at(-1)!.close - right.upperPrice))[0];
  const resistance = input.zones.filter((zone) => zone.type === 'RESISTANCE')
    .sort((left, right) => Math.abs(input.candles5m.at(-1)!.close - left.lowerPrice) - Math.abs(input.candles5m.at(-1)!.close - right.lowerPrice))[0];
  const rangeHistory = input.candles5m.slice(-30).map((candle) => candle.high - candle.low);
  const bodyHistory = input.candles5m.slice(-30).map((candle) => Math.abs(candle.close - candle.open));
  const normalized = input.candles5m.slice(-30).map((candle, index, recent) => {
    const range = Math.max(candle.high - candle.low, Number.EPSILON);
    const body = Math.abs(candle.close - candle.open);
    const upperWick = candle.high - Math.max(candle.open, candle.close);
    const lowerWick = Math.min(candle.open, candle.close) - candle.low;
    return Object.freeze({
      bodyAtr: body / input.atr,
      rangeAtr: range / input.atr,
      upperWickAtr: upperWick / input.atr,
      lowerWickAtr: lowerWick / input.atr,
      bodyToRange: body / range,
      upperWickToRange: upperWick / range,
      lowerWickToRange: lowerWick / range,
      closeLocation: (candle.close - candle.low) / range,
      openLocation: (candle.open - candle.low) / range,
      direction: Math.sign(candle.close - candle.open) as -1 | 0 | 1,
      gapAtr: index === 0 ? 0 : (candle.open - recent[index - 1].close) / input.atr,
      rangePercentile: percentile(rangeHistory, range),
      relativeToSupportAtr: support ? (candle.close - support.upperPrice) / input.atr : 20,
      relativeToResistanceAtr: resistance ? (resistance.lowerPrice - candle.close) / input.atr : 20,
    });
  });
  const windows = Object.freeze({
    '3': sequence(normalized, 3),
    '5': sequence(normalized, 5),
    '15': sequence(normalized, 15),
    '30': sequence(normalized, 30),
  });
  const latest = input.candles5m.at(-1)!;
  const previous = input.candles5m.at(-2)!;
  const location: CandleLocationFeatures = Object.freeze({
    nearestSupportAtr: support ? (latest.close - support.upperPrice) / input.atr : 20,
    nearestResistanceAtr: resistance ? (resistance.lowerPrice - latest.close) / input.atr : 20,
    insideSupportZone: Boolean(support && latest.close >= support.lowerPrice && latest.close <= support.upperPrice),
    insideResistanceZone: Boolean(resistance && latest.close >= resistance.lowerPrice && latest.close <= resistance.upperPrice),
    supportPenetrationAtr: support ? Math.max(0, support.upperPrice - latest.low) / input.atr : 0,
    resistancePenetrationAtr: resistance ? Math.max(0, latest.high - resistance.lowerPrice) / input.atr : 0,
    closeBackAboveSupport: Boolean(support && latest.low < support.upperPrice && latest.close > support.upperPrice),
    closeBackBelowResistance: Boolean(resistance && latest.high > resistance.lowerPrice && latest.close < resistance.lowerPrice),
    rejectionFromSupport: support ? clamp((Math.min(latest.open, latest.close) - latest.low) / Math.max(latest.high - latest.low, Number.EPSILON) * support.strengthScore) : 0,
    rejectionFromResistance: resistance ? clamp((latest.high - Math.max(latest.open, latest.close)) / Math.max(latest.high - latest.low, Number.EPSILON) * resistance.strengthScore) : 0,
    supportStrength: support?.strengthScore ?? 0,
    resistanceStrength: resistance?.strengthScore ?? 0,
  });
  const sequence5 = windows['5'];
  const recentRanges = input.candles5m.slice(-15).map((candle) => (candle.high - candle.low) / input.atr);
  const impulse = input.candles5m.slice(-15, -5);
  const impulseMove = impulse.length > 1 ? impulse.at(-1)!.close - impulse[0].open : 0;
  const pullbackMove = latest.close - input.candles5m.at(-6)!.close;
  const pullback: PullbackFeatures = Object.freeze({
    impulseAtr: Math.abs(impulseMove) / input.atr,
    impulseBars: impulse.length,
    depthAtr: Math.abs(pullbackMove) / input.atr,
    retracementFraction: Math.abs(impulseMove) > 0 ? clamp(Math.abs(pullbackMove / impulseMove), 0, 3) : 0,
    pullbackBars: 5,
    pullbackVelocity: Math.abs(pullbackMove) / input.atr / 5,
    rangeCompression: sequence5.rangeCompression,
    momentumDecay: sequence5.candleDeceleration,
    distanceToZoneAtr: Math.min(Math.abs(location.nearestSupportAtr), Math.abs(location.nearestResistanceAtr)),
    rejectionScore: sequence5.rejectionScore,
    resumptionScore: clamp(sequence5.momentumPersistence * (1 - sequence5.exhaustionScore)),
  });
  const priorRange = Math.max(previous.high - previous.low, Number.EPSILON);
  const latestRange = latest.high - latest.low;
  const brokeResistance = Boolean(resistance && previous.high > resistance.upperPrice);
  const brokeSupport = Boolean(support && previous.low < support.lowerPrice);
  const returnedInside = brokeResistance
    ? latest.close < resistance!.upperPrice
    : brokeSupport ? latest.close > support!.lowerPrice : false;
  const fadeout: FadeoutFeatures = Object.freeze({
    breakoutExcursionAtr: brokeResistance ? (previous.high - resistance!.upperPrice) / input.atr
      : brokeSupport ? (support!.lowerPrice - previous.low) / input.atr : 0,
    breakoutBodyScore: Math.abs(previous.close - previous.open) / priorRange,
    barsOutsideZone: brokeResistance || brokeSupport ? 1 : 0,
    followThroughScore: clamp(Math.abs(latest.close - previous.close) / input.atr),
    failureScore: returnedInside ? clamp(sequence5.rejectionScore + sequence5.failedBreakoutCandleScore) : 0,
    closeBackInsideScore: returnedInside ? 1 : 0,
    reversalStrength: returnedInside ? clamp(Math.abs(latest.close - previous.close) / input.atr) : 0,
    volatilityExpansion: average(recentRanges.slice(-5)) / Math.max(average(recentRanges.slice(0, 10)), Number.EPSILON) - 1,
  });
  const wickHistory = input.candles5m.slice(-30).map((candle) =>
    (candle.high - Math.max(candle.open, candle.close)) + (Math.min(candle.open, candle.close) - candle.low));
  const meanRange5 = average(rangeHistory.slice(-5)) / input.atr;
  const meanRange15 = average(rangeHistory.slice(-15)) / input.atr;
  const meanRange30 = average(rangeHistory) / input.atr;
  const volatility: CandleVolatilityFeatures = Object.freeze({
    currentRangeAtr: latestRange / input.atr,
    meanRange5,
    meanRange15,
    meanRange30,
    rangeAcceleration: meanRange15 > 0 ? meanRange5 / meanRange15 - 1 : 0,
    rangePercentile: percentile(rangeHistory, latestRange),
    bodyPercentile: percentile(bodyHistory, Math.abs(latest.close - latest.open)),
    wickPercentile: percentile(wickHistory, wickHistory.at(-1)!),
    compressionRatio: meanRange30 > 0 ? meanRange5 / meanRange30 : 1,
    expansionRatio: meanRange15 > 0 ? meanRange5 / meanRange15 : 1,
  });
  const spreadToAtr = input.spreadPips / Math.max(input.atr / (input.pair.replace(/[^A-Z]/gi, '').endsWith('JPY') ? 0.01 : 0.0001), Number.EPSILON);
  const liquidity: LiquidityActivityFeatures = Object.freeze({
    spreadPips: input.spreadPips,
    spreadToAtr,
    spreadPercentile: input.activity?.spreadPercentile ?? 0.5,
    quoteActivityZ: input.activity?.quoteActivityZ ?? null,
    tickActivityZ: input.activity?.tickActivityZ ?? null,
    priceChangeFrequencyZ: input.activity?.priceChangeFrequencyZ ?? null,
    liquidityStressScore: clamp(spreadToAtr * 5 + Math.max(0, (input.activity?.spreadPercentile ?? 0.5) - 0.5)),
    activityAvailable: [input.activity?.quoteActivityZ, input.activity?.tickActivityZ, input.activity?.priceChangeFrequencyZ]
      .every((value) => typeof value === 'number' && Number.isFinite(value)),
  });
  const directionalBias = average(normalized.slice(-5).map((candle) => candle.direction));
  const candlePattern = Object.freeze({
    continuationScore: clamp(sequence5.momentumPersistence * (1 - sequence5.exhaustionScore)),
    reversalScore: clamp(sequence5.rejectionScore * (1 - sequence5.momentumPersistence) + fadeout.failureScore),
    exhaustionScore: sequence5.exhaustionScore,
    indecisionScore: sequence5.indecisionScore,
    directionalBias,
  });
  const hourlyReturns = input.hourlyCloses.slice(-25).map((close, index, values) =>
    index === 0 ? 0 : (close - values[index - 1]) / input.atr).slice(1);
  const news = input.news ?? Object.freeze({
    available: false,
    sentimentDifferential: 0,
    hawkishnessDifferential: 0,
    inflationConcern: 0,
    growthConcern: 0,
    riskOffScore: 0,
    noveltyScore: 0,
    newsVelocity: 0,
    minutesSinceMaterialNews: null,
    eventIds: Object.freeze([]),
    asOf: null,
  });
  if (news.asOf && new Date(news.asOf) > input.detectedAt) throw new Error('News state was not known at candidate decision time');
  return Object.freeze({
    normalizedCandles: Object.freeze(normalized),
    candleWindows5m: windows,
    hourlyReturnWindows: Object.freeze({
      '3': Object.freeze(hourlyReturns.slice(-3)),
      '8': Object.freeze(hourlyReturns.slice(-8)),
      '24': Object.freeze(hourlyReturns.slice(-24)),
    }),
    candlePattern,
    location,
    pullback,
    fadeout,
    volatility,
    liquidity,
    macro: calculatePairMacroFeatures({ pair: input.pair, detectedAt: input.detectedAt, currencyStates: input.currencyStates }),
    news,
    rawWindowRef: input.rawWindowRef ?? null,
  });
}

export const MARKET_STATE_EMBEDDING_VERSION = 'market-state-embedding-1.0.0';

export function buildMarketStateEmbedding(features: MarketStateFeatures): readonly number[] {
  const sequence5 = features.candleWindows5m['5'];
  const sequence15 = features.candleWindows5m['15'];
  const vector = [
    sequence5.averageBodyAtr, sequence5.averageRangeAtr, sequence5.upperWickPressure,
    sequence5.lowerWickPressure, sequence5.rangeExpansion, sequence5.compressionScore,
    sequence5.momentumPersistence, sequence5.rejectionScore, sequence5.exhaustionScore,
    sequence5.breakoutCandleScore, sequence5.failedBreakoutCandleScore,
    sequence15.rangeExpansion, sequence15.momentumPersistence, sequence15.compressionScore,
    features.location.nearestSupportAtr, features.location.nearestResistanceAtr,
    features.location.supportStrength, features.location.resistanceStrength,
    features.pullback.impulseAtr, features.pullback.depthAtr, features.pullback.retracementFraction,
    features.pullback.momentumDecay, features.pullback.resumptionScore,
    features.fadeout.breakoutExcursionAtr, features.fadeout.failureScore,
    features.fadeout.closeBackInsideScore, features.fadeout.reversalStrength,
    features.volatility.currentRangeAtr, features.volatility.rangeAcceleration,
    features.volatility.rangePercentile, features.volatility.compressionRatio,
    features.liquidity.spreadToAtr, features.liquidity.spreadPercentile,
    features.macro.inflationSurpriseDifferential, features.macro.policyRateDifferential,
    features.macro.centralBankBiasDifferential, features.macro.growthSurpriseDifferential,
    features.macro.yield2yDifferential, features.macro.economicSurpriseDifferential,
    features.news.sentimentDifferential, features.news.hawkishnessDifferential,
    features.news.riskOffScore, features.news.noveltyScore,
  ];
  if (vector.some((value) => !Number.isFinite(value))) throw new Error('Market-state embedding contains non-finite values');
  return Object.freeze(vector);
}