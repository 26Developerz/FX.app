import { describe, expect, test } from 'bun:test';
import { decideUnifiedExit } from '../src/services/unified-exit-policy';

const base = {
  pair: 'EURUSD',
  side: 'BUY' as const,
  entryPrice: 1.1,
  initialStopPrice: 1.09,
  currentStopPrice: 1.09,
  takeProfitPrice: 1.12,
  currentPrice: 1.104,
  currentAtr: 0.004,
  supportPrice: 1.09,
  resistancePrice: 1.12,
  exhaustionScore: 0.2,
};

describe('unified exit policy', () => {
  test('keeps a valid position before its protection threshold', () => {
    expect(decideUnifiedExit(base).action).toBe('KEEP');
  });

  test('tightens at sufficient R and never loosens the current stop', () => {
    const decision = decideUnifiedExit({ ...base, currentPrice: 1.108 });
    expect(decision.action).toBe('TIGHTEN');
    expect(decision.nextStopPrice).toBeGreaterThan(base.currentStopPrice);
    expect(decideUnifiedExit({ ...base, currentPrice: 1.108, currentStopPrice: 1.104 }).action)
      .toBe('KEEP');
  });

  test('closes invalidated structure independent of entry authority', () => {
    expect(decideUnifiedExit({ ...base, currentPrice: 1.089 }).action).toBe('CLOSE');
  });

  test('takes profit at the target or after profitable exhaustion', () => {
    expect(decideUnifiedExit({ ...base, currentPrice: 1.12 }).action).toBe('TAKE_PROFIT');
    expect(decideUnifiedExit({ ...base, currentPrice: 1.116, exhaustionScore: 0.9 }).action)
      .toBe('TAKE_PROFIT');
  });
});