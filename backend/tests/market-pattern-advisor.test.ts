import { describe, expect, test } from 'bun:test';
import {
  assessHistoricalPattern,
  classifyPatternRegime,
  convertToHeikinAshi,
  createHeikinAshiSignature,
  type HeikinAshiCandle,
} from '../src/services/market-pattern-advisor';

describe('market pattern advisor', () => {
  test('converts raw candles to complete Heikin-Ashi candles', () => {
    const candles = convertToHeikinAshi([
      { open: 1, high: 3, low: 0, close: 2 },
      { open: 2, high: 4, low: 1, close: 3 },
    ]);
    expect(candles[0]).toEqual({ open: 1.5, high: 3, low: 0, close: 1.5 });
    expect(candles[1]).toEqual({ open: 1.5, high: 4, low: 1, close: 2.5 });
  });

  test('creates deterministic size-neutral body signatures', () => {
    const rawCandles = [
      { open: 1, high: 2, low: 0, close: 2 },
      { open: 2, high: 4, low: 1, close: 4 },
    ];
    const signature = createHeikinAshiSignature(convertToHeikinAshi(rawCandles));
    const scaledSignature = createHeikinAshiSignature(convertToHeikinAshi(
      rawCandles.map((candle) => ({
        open: candle.open * 10,
        high: candle.high * 10,
        low: candle.low * 10,
        close: candle.close * 10,
      }))
    ));
    expect(signature).toBe('ha0:-0.31 ha1:1.69');
    expect(scaledSignature).toBe(signature);
  });

  test('classifies bullish continuation and insufficient history', () => {
    const candles: HeikinAshiCandle[] = [
      { open: 1, high: 2, low: 0, close: 1.2 },
      { open: 1.2, high: 2, low: 1, close: 1.3 },
      { open: 1.3, high: 2, low: 1, close: 1.5 },
      { open: 1.5, high: 2, low: 1, close: 1.9 },
    ];
    expect(classifyPatternRegime(candles)).toBe('REGIME:BULLISH_CONTINUATION_STRONG');
    expect(classifyPatternRegime(candles.slice(0, 3))).toBe('REGIME:UNDETERMINED');
  });

  test('blocks patterns at the configured trained stop-out threshold', () => {
    expect(assessHistoricalPattern([
      { isTrained: true, exitReason: 'STOP_LOSS', grossPips: -10 },
      { isTrained: true, exitReason: 'STOP_LOSS', grossPips: -8 },
      { isTrained: true, exitReason: 'TAKE_PROFIT', grossPips: 20 },
      { isTrained: false, exitReason: 'STOP_LOSS' },
    ])).toEqual({
      sampleSize: 4,
      trainedSampleSize: 3,
      stopOutRate: 2 / 3,
      winRate: 1 / 3,
      averagePips: 2 / 3,
      shouldBlock: true,
    });
  });
});