import type { RawCandle } from './market-pattern-advisor.js';

export type MarketStructureRegime =
  | 'INSUFFICIENT_DEPTH'
  | 'INVALID_OHLC_DATA'
  | 'STRUCTURE:RETESTING_RESISTANCE'
  | 'STRUCTURE:RETESTING_SUPPORT'
  | 'STRUCTURE:BREAKOUT_PULLBACK_VALIDATED'
  | 'STRUCTURE:BREAKOUT_FADEOUT_EXHAUSTION'
  | 'STRUCTURE:NORMAL_REGIME';

export type MarketStructureBias =
  | 'HARVEST_OR_SHORT'
  | 'HARVEST_OR_LONG'
  | 'ACCELERATE_TREND_ENTRY'
  | 'ABORT_AND_PROTECT'
  | 'NEUTRAL';

export interface MarketStructureAnalysis {
  regime: MarketStructureRegime;
  actionBias: MarketStructureBias;
  sizeScale: number;
  takeProfitScale: number;
  stopScale: number;
  resistance: number | null;
  support: number | null;
  averageRange: number | null;
}

function isValidCandle(candle: RawCandle): boolean {
  return (
    [candle.open, candle.high, candle.low, candle.close].every(Number.isFinite) &&
    candle.low <= candle.high &&
    candle.open <= candle.high &&
    candle.close <= candle.high &&
    candle.low <= candle.open &&
    candle.low <= candle.close
  );
}

function result(
  regime: MarketStructureRegime,
  actionBias: MarketStructureBias,
  scales: [number, number, number],
  levels: { resistance: number; support: number; averageRange: number } | null
): MarketStructureAnalysis {
  return {
    regime,
    actionBias,
    sizeScale: scales[0],
    takeProfitScale: scales[1],
    stopScale: scales[2],
    resistance: levels?.resistance ?? null,
    support: levels?.support ?? null,
    averageRange: levels?.averageRange ?? null,
  };
}

export function analyzeInstitutionalMarketStructure(
  candles: readonly RawCandle[]
): MarketStructureAnalysis {
  if (candles.length < 15) {
    return result('INSUFFICIENT_DEPTH', 'NEUTRAL', [1, 1, 1], null);
  }
  const window = candles.slice(-15);
  if (!window.every(isValidCandle)) {
    return result('INVALID_OHLC_DATA', 'ABORT_AND_PROTECT', [0, 1, 1], null);
  }

  const baseWindow = window.slice(0, 8);
  const breakoutWindow = window.slice(8, 12);
  const validationWindow = window.slice(12);
  const recent = validationWindow[validationWindow.length - 1];
  const resistance = Math.max(...baseWindow.map((candle) => candle.high));
  const support = Math.min(...baseWindow.map((candle) => candle.low));
  const calculatedAverageRange = window.reduce(
    (total, candle) => total + (candle.high - candle.low),
    0
  ) / window.length;
  const averageRange = calculatedAverageRange > 0 ? calculatedAverageRange : 0.001;
  const levels = { resistance, support, averageRange };
  const validationBodies = validationWindow.map(
    (candle) => Math.abs(candle.close - candle.open)
  );
  const pushedPastResistance = Math.max(
    ...validationWindow.map((candle) => candle.high)
  ) > resistance;
  const pushedBelowSupport = Math.min(
    ...validationWindow.map((candle) => candle.low)
  ) < support;

  if (
    (pushedPastResistance || pushedBelowSupport) &&
    validationBodies.every((body) => body < averageRange * 0.35)
  ) {
    return result(
      'STRUCTURE:BREAKOUT_FADEOUT_EXHAUSTION',
      'ABORT_AND_PROTECT',
      [0, 1, 2],
      levels
    );
  }

  const breakoutHigh = Math.max(...breakoutWindow.map((candle) => candle.high));
  const isRetestingBreaker = (
    recent.low <= resistance + averageRange * 0.15 &&
    recent.low >= resistance - averageRange * 0.15
  );
  if (breakoutHigh > resistance && isRetestingBreaker && recent.close > recent.low) {
    return result(
      'STRUCTURE:BREAKOUT_PULLBACK_VALIDATED',
      'ACCELERATE_TREND_ENTRY',
      [1.5, 1.8, 1],
      levels
    );
  }

  if (
    recent.high >= resistance - averageRange * 0.15 &&
    recent.close < recent.high &&
    recent.close > recent.open
  ) {
    return result(
      'STRUCTURE:RETESTING_RESISTANCE',
      'HARVEST_OR_SHORT',
      [1.3, 1.5, 0.8],
      levels
    );
  }

  if (
    recent.low <= support + averageRange * 0.15 &&
    recent.close > recent.low &&
    recent.close < recent.open
  ) {
    return result(
      'STRUCTURE:RETESTING_SUPPORT',
      'HARVEST_OR_LONG',
      [1.3, 1.5, 0.8],
      levels
    );
  }

  return result('STRUCTURE:NORMAL_REGIME', 'NEUTRAL', [1, 1, 1], levels);
}