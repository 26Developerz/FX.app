import { describe, expect, test } from 'bun:test';
import { TechnicalIndicatorEngine } from '../src/services/technical-indicator-engine';

describe('TechnicalIndicatorEngine', () => {
  test('seeds EMA from an SMA and smooths subsequent prices', () => {
    expect(TechnicalIndicatorEngine.calculateEMA([1, 2, 3, 4], 3)).toBe(3);
    expect(TechnicalIndicatorEngine.calculateEMA([1, 2], 3)).toBe(0);
  });

  test('requires complete macro and micro windows before alignment', () => {
    expect(TechnicalIndicatorEngine.checkTrendAlignment([1, 2], [1, 2]))
      .toBe('NO_ALIGNMENT');
  });

  test('identifies bullish and bearish dual-timeframe alignment', () => {
    const bullishMacro = [...Array(199).fill(1), 2];
    const bullishMicro = Array.from({ length: 21 }, (_, index) => index + 1);
    expect(TechnicalIndicatorEngine.checkTrendAlignment(bullishMacro, bullishMicro))
      .toBe('LONG_ONLY');

    const bearishMacro = [...Array(199).fill(2), 1];
    const bearishMicro = Array.from({ length: 21 }, (_, index) => 21 - index);
    expect(TechnicalIndicatorEngine.checkTrendAlignment(bearishMacro, bearishMicro))
      .toBe('SHORT_ONLY');
  });

  test('rejects invalid periods and non-finite values', () => {
    expect(() => TechnicalIndicatorEngine.calculateEMA([1], 0)).toThrow();
    expect(() => TechnicalIndicatorEngine.calculateEMA([1, Number.NaN], 2)).toThrow();
  });
});