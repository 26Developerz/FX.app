export interface StrategyCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type StrategyDirection = 'LONG' | 'SHORT';

export interface DirectionalMovement {
  plusDi: number;
  minusDi: number;
}

export interface PrecisionEntrySnapshot {
  signal: StrategyDirection | null;
  anchorDirection: StrategyDirection | null;
  m15Ema21: number;
  m15Dmi: DirectionalMovement;
  m5Rsi10: number;
  m1Ema9: number;
  m1Dmi: DirectionalMovement;
  m1PreviousDmi: DirectionalMovement;
  pullbackConfirmed: boolean;
}

export type PrecisionEntryConditions = Omit<PrecisionEntrySnapshot, 'signal'> & {
  m1Close: number;
};

const DMI_PERIOD = 10;
const RSI_PERIOD = 10;
const PULLBACK_LOOKBACK = 2;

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

function calculateDmiSeries(
  candles: StrategyCandle[],
  period: number
): DirectionalMovement[] | null {
  if (candles.length < period + 2) return null;

  const trueRanges: number[] = [];
  const plusMovements: number[] = [];
  const minusMovements: number[] = [];

  for (let index = 1; index < candles.length; index++) {
    const candle = candles[index];
    const previous = candles[index - 1];
    const upwardMove = candle.high - previous.high;
    const downwardMove = previous.low - candle.low;

    trueRanges.push(
      Math.max(
        candle.high - candle.low,
        Math.abs(candle.high - previous.close),
        Math.abs(candle.low - previous.close)
      )
    );
    plusMovements.push(upwardMove > downwardMove && upwardMove > 0 ? upwardMove : 0);
    minusMovements.push(
      downwardMove > upwardMove && downwardMove > 0 ? downwardMove : 0
    );
  }

  let smoothedRange = trueRanges.slice(0, period).reduce((sum, value) => sum + value, 0);
  let smoothedPlus = plusMovements
    .slice(0, period)
    .reduce((sum, value) => sum + value, 0);
  let smoothedMinus = minusMovements
    .slice(0, period)
    .reduce((sum, value) => sum + value, 0);
  const series: DirectionalMovement[] = [];

  const appendDmi = () => {
    if (smoothedRange <= 0) {
      series.push({ plusDi: 0, minusDi: 0 });
      return;
    }
    series.push({
      plusDi: (100 * smoothedPlus) / smoothedRange,
      minusDi: (100 * smoothedMinus) / smoothedRange,
    });
  };

  appendDmi();
  for (let index = period; index < trueRanges.length; index++) {
    smoothedRange =
      smoothedRange - smoothedRange / period + trueRanges[index];
    smoothedPlus = smoothedPlus - smoothedPlus / period + plusMovements[index];
    smoothedMinus =
      smoothedMinus - smoothedMinus / period + minusMovements[index];
    appendDmi();
  }

  return series;
}

function touchedEma(candles: StrategyCandle[], ema: number): boolean {
  return candles
    .slice(-PULLBACK_LOOKBACK)
    .some((candle) => candle.low <= ema && candle.high >= ema);
}

export function selectPrecisionEntry(
  conditions: PrecisionEntryConditions
): StrategyDirection | null {
  const {
    anchorDirection,
    m5Rsi10,
    m1Ema9,
    m1Dmi,
    m1PreviousDmi,
    pullbackConfirmed,
    m1Close,
  } = conditions;
  const bullishCross =
    m1PreviousDmi.plusDi <= m1PreviousDmi.minusDi &&
    m1Dmi.plusDi > m1Dmi.minusDi;
  const bearishCross =
    m1PreviousDmi.minusDi <= m1PreviousDmi.plusDi &&
    m1Dmi.minusDi > m1Dmi.plusDi;

  if (
    anchorDirection === 'LONG' &&
    m5Rsi10 > 50 &&
    m5Rsi10 < 70 &&
    pullbackConfirmed &&
    m1Close >= m1Ema9 &&
    bullishCross
  ) {
    return 'LONG';
  }

  if (
    anchorDirection === 'SHORT' &&
    m5Rsi10 < 50 &&
    m5Rsi10 > 30 &&
    pullbackConfirmed &&
    m1Close <= m1Ema9 &&
    bearishCross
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
  const m5Rsi10 = calculateRsi(m5Candles, RSI_PERIOD);
  const m15DmiSeries = calculateDmiSeries(m15Candles, DMI_PERIOD);
  const m1DmiSeries = calculateDmiSeries(m1Candles, DMI_PERIOD);
  const m15Dmi = m15DmiSeries?.at(-1);
  const m1Dmi = m1DmiSeries?.at(-1);
  const m1PreviousDmi = m1DmiSeries?.at(-2);
  const m15Close = m15Candles.at(-1)?.close;
  const m1Close = m1Candles.at(-1)?.close;

  if (
    m15Ema21 === null ||
    m1Ema9 === null ||
    m5Rsi10 === null ||
    !m15Dmi ||
    !m1Dmi ||
    !m1PreviousDmi ||
    m15Close === undefined ||
    m1Close === undefined
  ) {
    return null;
  }

  const anchorDirection: StrategyDirection | null =
    m15Close > m15Ema21 && m15Dmi.plusDi > m15Dmi.minusDi
      ? 'LONG'
      : m15Close < m15Ema21 && m15Dmi.minusDi > m15Dmi.plusDi
        ? 'SHORT'
        : null;
  const pullbackConfirmed = touchedEma(m1Candles, m1Ema9);
  const conditions: PrecisionEntryConditions = {
    anchorDirection,
    m15Ema21,
    m15Dmi,
    m5Rsi10,
    m1Ema9,
    m1Dmi,
    m1PreviousDmi,
    pullbackConfirmed,
    m1Close,
  };

  return { signal: selectPrecisionEntry(conditions), ...conditions };
}