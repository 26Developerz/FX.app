import { describe, expect, test } from 'bun:test';
import { scanMarket } from '../src/services/multi-opportunity-scanner';
import { evaluateScannerCandidateCounterfactual } from '../src/services/scanner-counterfactual-evaluator';
import type { RawCandle } from '../src/services/market-pattern-advisor';

function candidate() {
  const candles: RawCandle[] = Array.from({ length: 40 }, (_, index) => {
    const open = 1.08 + index * 0.0002;
    return { open, high: open + 0.0003, low: open - 0.0001, close: open + 0.0002 };
  });
  return scanMarket({
    pair: 'EURUSD',
    oneHourCloses: Array.from({ length: 220 }, (_, index) => 1.04 + index * 0.0002),
    fiveMinuteCandles: candles,
    bid: candles.at(-1)!.close,
    ask: candles.at(-1)!.close + 0.0001,
    marketEventTime: new Date('2026-08-06T12:00:00Z'),
    receivedAt: new Date('2026-08-06T12:00:00.100Z'),
  }).candidates[0];
}

describe('scanner counterfactual evaluator', () => {
  test('labels a chronological target with normalized cost and excursions', () => {
    const value = candidate();
    const target = value.currentEntryPrice + 0.01;
    const outcome = evaluateScannerCandidateCounterfactual(value, [
      { open: value.currentEntryPrice, high: value.currentEntryPrice + 0.0005, low: value.currentEntryPrice - 0.0002, close: value.currentEntryPrice + 0.0003 },
      { open: value.currentEntryPrice + 0.0003, high: target, low: value.currentEntryPrice, close: target - 0.0001 },
    ]);
    expect(outcome?.label).toBe('TARGET_BEFORE_STOP');
    expect(outcome?.holdingMinutes).toBe(10);
    expect(outcome?.maximumFavorableExcursionR).toBeGreaterThan(0);
    expect(outcome?.netReturnR).toBeLessThan(2 * value.proposedTargetScale);
  });

  test('does not manufacture a label for an ambiguous same-bar path', () => {
    const value = candidate();
    expect(evaluateScannerCandidateCounterfactual(value, [{
      open: value.currentEntryPrice,
      high: value.currentEntryPrice + 0.1,
      low: value.currentEntryPrice - 0.1,
      close: value.currentEntryPrice,
    }])).toBeNull();
  });
});