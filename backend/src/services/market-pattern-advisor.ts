export interface RawCandle {
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface HeikinAshiCandle extends RawCandle {}

export type PatternRegime =
  | 'REVERSAL:BULLISH_ENGULFING_CONFIRMED'
  | 'REVERSAL:BEARISH_ENGULFING_CONFIRMED'
  | 'REVERSAL:BULLISH_EXHAUSTION_DOJI'
  | 'REVERSAL:BEARISH_EXHAUSTION_DOJI'
  | 'REGIME:BULLISH_CONTINUATION_STRONG'
  | 'REGIME:BEARISH_CONTINUATION_STRONG'
  | 'REGIME:INDECISION_CONSOLIDATION'
  | 'REGIME:UNDETERMINED';

export interface HistoricalPatternMatch {
  exitReason?: string;
  isTrained?: boolean;
  grossPips?: number;
  netProfitUsd?: number;
}

export interface HistoricalPatternAssessment {
  sampleSize: number;
  trainedSampleSize: number;
  stopOutRate: number;
  winRate: number;
  averagePips: number;
  shouldBlock: boolean;
}

function assertCandle(candle: RawCandle): void {
  if (![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) {
    throw new Error('Candle OHLC values must be finite');
  }
  if (candle.high < candle.low) throw new Error('Candle high cannot be below low');
}

export function convertToHeikinAshi(
  candles: readonly RawCandle[]
): HeikinAshiCandle[] {
  if (candles.length === 0) return [];
  candles.forEach(assertCandle);

  const first = candles[0];
  const firstClose = (first.open + first.high + first.low + first.close) / 4;
  const firstOpen = (first.open + first.close) / 2;
  const transformed: HeikinAshiCandle[] = [{
    open: firstOpen,
    high: Math.max(first.high, firstOpen, firstClose),
    low: Math.min(first.low, firstOpen, firstClose),
    close: firstClose,
  }];

  for (let index = 1; index < candles.length; index += 1) {
    const candle = candles[index];
    const previous = transformed[index - 1];
    const close = (candle.open + candle.high + candle.low + candle.close) / 4;
    const open = (previous.open + previous.close) / 2;
    transformed.push({
      open,
      high: Math.max(candle.high, open, close),
      low: Math.min(candle.low, open, close),
      close,
    });
  }

  return transformed;
}

export function createHeikinAshiSignature(
  candles: readonly HeikinAshiCandle[]
): string {
  if (candles.length === 0) return '';
  const bodies = candles.map((candle) => candle.close - candle.open);
  const mean = bodies.reduce((total, value) => total + value, 0) / bodies.length;
  const variance = bodies.reduce(
    (total, value) => total + (value - mean) ** 2,
    0
  ) / bodies.length;
  const standardDeviation = Math.sqrt(variance) || 1;
  return bodies
    .map((body, index) => `ha${index}:${Number((body / standardDeviation).toFixed(2))}`)
    .join(' ');
}

export function classifyPatternRegime(
  candles: readonly HeikinAshiCandle[]
): PatternRegime {
  if (candles.length < 4) return 'REGIME:UNDETERMINED';
  const thirdLatest = candles[candles.length - 3];
  const secondLatest = candles[candles.length - 2];
  const latest = candles[candles.length - 1];
  const thirdBody = thirdLatest.close - thirdLatest.open;
  const secondBody = secondLatest.close - secondLatest.open;
  const latestBody = latest.close - latest.open;

  if (secondBody < 0 && latestBody > 0 && latestBody > Math.abs(secondBody) * 1.5) {
    return 'REVERSAL:BULLISH_ENGULFING_CONFIRMED';
  }
  if (secondBody > 0 && latestBody < 0 && Math.abs(latestBody) > secondBody * 1.5) {
    return 'REVERSAL:BEARISH_ENGULFING_CONFIRMED';
  }

  const latestRange = latest.high - latest.low;
  const isLatestDoji = latestRange > 0 && Math.abs(latestBody) < latestRange * 0.15;
  if (
    thirdBody < 0 && secondBody < 0 &&
    Math.abs(secondBody) < Math.abs(thirdBody) * 0.4 && isLatestDoji
  ) {
    return 'REVERSAL:BULLISH_EXHAUSTION_DOJI';
  }
  if (
    thirdBody > 0 && secondBody > 0 &&
    Math.abs(secondBody) < Math.abs(thirdBody) * 0.4 && isLatestDoji
  ) {
    return 'REVERSAL:BEARISH_EXHAUSTION_DOJI';
  }
  if (secondBody > 0 && latestBody > 0 && latestBody >= secondBody) {
    return 'REGIME:BULLISH_CONTINUATION_STRONG';
  }
  if (secondBody < 0 && latestBody < 0 && latestBody <= secondBody) {
    return 'REGIME:BEARISH_CONTINUATION_STRONG';
  }
  return 'REGIME:INDECISION_CONSOLIDATION';
}

export function assessHistoricalPattern(
  matches: readonly HistoricalPatternMatch[],
  blockThreshold = 0.66
): HistoricalPatternAssessment {
  if (blockThreshold < 0 || blockThreshold > 1) {
    throw new Error('Block threshold must be between zero and one');
  }
  const trained = matches.filter((match) => match.isTrained === true);
  const stopOuts = trained.filter((match) => match.exitReason === 'STOP_LOSS').length;
  const wins = trained.filter((match) => match.exitReason === 'TAKE_PROFIT').length;
  const totalPips = trained.reduce(
    (total, match) => total + (Number.isFinite(match.grossPips) ? Number(match.grossPips) : 0),
    0
  );
  const denominator = trained.length || 1;
  const stopOutRate = stopOuts / denominator;
  return {
    sampleSize: matches.length,
    trainedSampleSize: trained.length,
    stopOutRate,
    winRate: wins / denominator,
    averagePips: totalPips / denominator,
    shouldBlock: trained.length > 0 && stopOutRate >= blockThreshold,
  };
}