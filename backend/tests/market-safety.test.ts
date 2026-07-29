import { describe, expect, test } from 'bun:test';
import {
  calculateAverageTrueRange,
  calculateSlippagePips,
  hasImminentHighImpactNews,
  isFlashSpike,
} from '../src/services/market-safety';

describe('economic calendar safety', () => {
  test('detects only future high-impact events inside thirty minutes', () => {
    const now = Date.parse('2026-07-28T12:00:00.000Z');
    expect(
      hasImminentHighImpactNews(
        [
          { impact: 'LOW', time: now + 60_000 },
          { impact: 'HIGH', time: now - 1 },
          { impact: 'HIGH', time: now + 31 * 60_000 },
          { impact: 'high', time: now + 29 * 60_000 },
        ],
        now
      )
    ).toBe(true);
    expect(hasImminentHighImpactNews({ events: [] }, now)).toBe(false);
  });

  test('accepts Unix seconds and milliseconds encoded as strings', () => {
    const now = Date.parse('2026-07-28T12:00:00.000Z');
    expect(
      hasImminentHighImpactNews(
        [{ impact: 'HIGH', time: String((now + 60_000) / 1000) }],
        now
      )
    ).toBe(true);
    expect(
      hasImminentHighImpactNews(
        [{ impact: 'HIGH', timestamp: String(now + 60_000) }],
        now
      )
    ).toBe(true);
  });
});

describe('volatility safety', () => {
  test('calculates ATR and detects only deviations above 2.5 ATR', () => {
    const candles = [
      { time: '1', open: 99, high: 101, low: 98, close: 100 },
      { time: '2', open: 100, high: 103, low: 99, close: 102 },
      { time: '3', open: 102, high: 104, low: 101, close: 103 },
    ];
    expect(calculateAverageTrueRange(candles)).toBe(3.5);
    expect(isFlashSpike(112, 103, 3.5)).toBe(true);
    expect(isFlashSpike(111.75, 103, 3.5)).toBe(false);
  });

  test('uses OANDA pip location for standard and JPY fill slippage', () => {
    expect(calculateSlippagePips(1.1, 1.1002, -4)).toBeCloseTo(2);
    expect(calculateSlippagePips(150, 150.02, -2)).toBeCloseTo(2);
  });
});