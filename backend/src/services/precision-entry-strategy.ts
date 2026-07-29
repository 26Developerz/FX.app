export interface StrategyCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type StrategyDirection = 'LONG' | 'SHORT';

export type ReversalPattern = 'REJECTION' | 'ENGULFING';

export interface PrecisionEntrySnapshot {
  signal: StrategyDirection | null;
  anchorDirection: StrategyDirection | null;
  m15Ema21: number;
  m5Rsi10: number;
  m1Ema9: number;
  m1Ema21: number;
  pullbackConfirmed: boolean;
  reversalDirection: StrategyDirection | null;
  reversalPattern: ReversalPattern | null;
  pullbackCandle: StrategyCandle | null;
  pullbackExtreme: number | null;
}

export type PrecisionEntryConditions = Omit<PrecisionEntrySnapshot, 'signal'> & {
  m1Close: number;
};

const RSI_PERIOD = 10;

function isValidCandle(candle: StrategyCandle): boolean {
  return (
    Number.isFinite(candle.open) &&
    Number.isFinite(candle.high) &&
    Number.isFinite(candle.low) &&
    Number.isFinite(candle.close) &&
    candle.open > 0 &&
    candle.low > 0 &&
    candle.high >= candle.low &&
    candle.open >= candle.low &&
    candle.open <= candle.high &&
    candle.close >= candle.low &&
    candle.close <= candle.high
  );
}

function calculateEma(candles: StrategyCandle[], period: number): number | null {
  if (candles.length < period) return null;

  const closes = candles.map((candle) => candle.close);
  let ema = closes.slice(0, period).reduce((sum, close) => sum + close, 0) / period;
  const multiplier = 2 / (period + 1);

  for (const close of closes.slice(period)) {
    ema = close * multiplier + ema * (1 - multiplier);
  }

  return Number.isFinite(ema) ? ema : null;
}

function calculateRsi(candles: StrategyCandle[], period: number): number | null {
  if (candles.length < period + 1) return null;

  const changes = candles
    .slice(1)
    .map((candle, index) => candle.close - candles[index].close);
  let averageGain =
    changes.slice(0, period).reduce((sum, change) => sum + Math.max(change, 0), 0) /
    period;
  let averageLoss =
    changes.slice(0, period).reduce((sum, change) => sum + Math.max(-change, 0), 0) /
    period;

  for (const change of changes.slice(period)) {
    averageGain = (averageGain * (period - 1) + Math.max(change, 0)) / period;
    averageLoss = (averageLoss * (period - 1) + Math.max(-change, 0)) / period;
  }

  if (averageLoss === 0) return averageGain === 0 ? 50 : 100;
  const relativeStrength = averageGain / averageLoss;
  return 100 - 100 / (1 + relativeStrength);
}

function touchesEma(candle: StrategyCandle, ema: number): boolean {
  return candle.low <= ema && candle.high >= ema;
}

function detectReversal(
  previous: StrategyCandle,
  current: StrategyCandle
): { direction: StrategyDirection; pattern: ReversalPattern } | null {
  const body = Math.abs(current.close - current.open);
  const upperWick = current.high - Math.max(current.open, current.close);
  const lowerWick = Math.min(current.open, current.close) - current.low;
  const bullishRejection =
    body > 0 && lowerWick >= body * 2;
  const bearishRejection =
    body > 0 && upperWick >= body * 2;
  const bullishEngulfing =
    current.close > current.open &&
    current.open < previous.low &&
    current.close > previous.high;
  const bearishEngulfing =
    current.close < current.open &&
    current.open > previous.high &&
    current.close < previous.low;

  if (bullishRejection) return { direction: 'LONG', pattern: 'REJECTION' };
  if (bearishRejection) return { direction: 'SHORT', pattern: 'REJECTION' };
  if (bullishEngulfing) return { direction: 'LONG', pattern: 'ENGULFING' };
  if (bearishEngulfing) return { direction: 'SHORT', pattern: 'ENGULFING' };
  return null;
}

export function selectPrecisionEntry(
  conditions: PrecisionEntryConditions
): StrategyDirection | null {
  const {
    anchorDirection,
    m5Rsi10,
    m1Ema9,
    pullbackConfirmed,
    reversalDirection,
    m1Close,
  } = conditions;

  if (
    anchorDirection === 'LONG' &&
    m5Rsi10 > 50 &&
    pullbackConfirmed &&
    reversalDirection === 'LONG' &&
    m1Close > m1Ema9 &&
    conditions.pullbackCandle !== null &&
    conditions.pullbackExtreme !== null
  ) {
    return 'LONG';
  }

  if (
    anchorDirection === 'SHORT' &&
    m5Rsi10 < 50 &&
    pullbackConfirmed &&
    reversalDirection === 'SHORT' &&
    m1Close < m1Ema9 &&
    conditions.pullbackCandle !== null &&
    conditions.pullbackExtreme !== null
  ) {
    return 'SHORT';
  }

  return null;
}

export function evaluatePrecisionEntry(
  m1Candles: StrategyCandle[],
  m5Candles: StrategyCandle[],
  m15Candles: StrategyCandle[]
): PrecisionEntrySnapshot | null {
  if (
    !m1Candles.every(isValidCandle) ||
    !m5Candles.every(isValidCandle) ||
    !m15Candles.every(isValidCandle)
  ) {
    return null;
  }

  const m15Ema21 = calculateEma(m15Candles, 21);
  const m1Ema9 = calculateEma(m1Candles, 9);
  const m1Ema21 = calculateEma(m1Candles, 21);
  const previousM1Ema9 = calculateEma(m1Candles.slice(0, -1), 9);
  const previousM1Ema21 = calculateEma(m1Candles.slice(0, -1), 21);
  const m5Rsi10 = calculateRsi(m5Candles, RSI_PERIOD);
  const m15Close = m15Candles.at(-1)?.close;
  const previousM1Candle = m1Candles.at(-2);
  const latestM1Candle = m1Candles.at(-1);
  const m1Close = m1Candles.at(-1)?.close;

  if (
    m15Ema21 === null ||
    m1Ema9 === null ||
    m1Ema21 === null ||
    previousM1Ema9 === null ||
    previousM1Ema21 === null ||
    m5Rsi10 === null ||
    m15Close === undefined ||
    !previousM1Candle ||
    !latestM1Candle ||
    m1Close === undefined
  ) {
    return null;
  }

  const anchorDirection: StrategyDirection | null =
    m15Close > m15Ema21
      ? 'LONG'
      : m15Close < m15Ema21
        ? 'SHORT'
        : null;
  const latestPullbackConfirmed =
    touchesEma(latestM1Candle, m1Ema9) ||
    touchesEma(latestM1Candle, m1Ema21);
  const previousPullbackConfirmed =
    touchesEma(previousM1Candle, previousM1Ema9) ||
    touchesEma(previousM1Candle, previousM1Ema21);
  const pullbackCandle = latestPullbackConfirmed
    ? latestM1Candle
    : previousPullbackConfirmed
      ? previousM1Candle
      : null;
  const pullbackConfirmed = pullbackCandle !== null;
  const pullbackExtreme =
    !pullbackConfirmed
      ? null
      : anchorDirection === 'LONG'
      ? Math.min(previousM1Candle.low, latestM1Candle.low)
      : anchorDirection === 'SHORT'
        ? Math.max(previousM1Candle.high, latestM1Candle.high)
        : null;
  const reversal = pullbackConfirmed
    ? detectReversal(previousM1Candle, latestM1Candle)
    : null;
  const conditions: PrecisionEntryConditions = {
    anchorDirection,
    m15Ema21,
    m5Rsi10,
    m1Ema9,
    m1Ema21,
    pullbackConfirmed,
    reversalDirection: reversal?.direction || null,
    reversalPattern: reversal?.pattern || null,
    pullbackCandle,
    pullbackExtreme,
    m1Close,
  };

  return { signal: selectPrecisionEntry(conditions), ...conditions };
}