import {
  classifyPatternRegime,
  convertToHeikinAshi,
  createHeikinAshiSignature,
  type PatternRegime,
  type RawCandle,
} from './market-pattern-advisor.js';

export interface DurableCandleInput extends RawCandle {
  timestampMs: number;
}

export interface DurablePatternSignature {
  throughTimestampMs: number;
  candleCount: number;
  signature: string;
  regime: PatternRegime;
}

export function calculateDurablePatternSignature(
  chronologicalCandles: readonly DurableCandleInput[]
): DurablePatternSignature | null {
  if (chronologicalCandles.length < 5) return null;
  const candles = chronologicalCandles.slice(-10);
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  for (const candle of candles) {
    if (!Number.isSafeInteger(candle.timestampMs) || candle.timestampMs <= previousTimestamp) {
      throw new Error('Durable candles must have strictly increasing timestamps');
    }
    previousTimestamp = candle.timestampMs;
  }
  const heikinAshi = convertToHeikinAshi(candles);
  return {
    throughTimestampMs: candles[candles.length - 1].timestampMs,
    candleCount: candles.length,
    signature: createHeikinAshiSignature(heikinAshi),
    regime: classifyPatternRegime(heikinAshi),
  };
}