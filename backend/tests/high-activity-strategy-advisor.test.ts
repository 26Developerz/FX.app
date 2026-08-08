import { describe, expect, test } from 'bun:test';
import { HighActivityStrategyAdvisor } from '../src/services/high-activity-strategy-advisor';
import type {
  PatternMemoryMatch,
  PatternOutcome,
} from '../src/services/chroma-memory-hub';

class FakePatternMemory {
  matches: PatternMemoryMatch[] = [];
  committed: Array<{ id: string; pair: string; signature: string; regime: string }> = [];
  outcomes: Array<{ id: string; outcome: PatternOutcome }> = [];

  async queryPatternMatches(): Promise<PatternMemoryMatch[]> {
    return this.matches;
  }

  async commitPatternObservation(
    id: string,
    pair: string,
    signature: string,
    regime: string
  ): Promise<void> {
    this.committed.push({ id, pair, signature, regime });
  }

  async updatePatternOutcome(id: string, outcome: PatternOutcome): Promise<boolean> {
    this.outcomes.push({ id, outcome });
    return true;
  }
}

const bullishMacro = [...Array(199).fill(1), 2];
const bullishMicro = Array.from({ length: 21 }, (_, index) => index + 1);
const bullishCandles = Array.from({ length: 10 }, (_, index) => ({
  open: 1 + index * 0.1,
  high: 1.2 + index * 0.1,
  low: 0.9 + index * 0.1,
  close: 1.15 + index * 0.1,
}));

describe('HighActivityStrategyAdvisor', () => {
  test('returns insufficient data without querying memory', async () => {
    const memory = new FakePatternMemory();
    const decision = await new HighActivityStrategyAdvisor(memory).evaluate({
      pair: 'EUR/USD',
      oneHourCloses: [1],
      fiveMinuteCloses: [1],
      rawCandles: bullishCandles,
    });
    expect(decision.status).toBe('INSUFFICIENT_DATA');
    expect(memory.committed).toHaveLength(0);
  });

  test('approves aligned candidates and records their pattern document', async () => {
    const memory = new FakePatternMemory();
    const decision = await new HighActivityStrategyAdvisor(memory).evaluate({
      pair: 'eurusd',
      oneHourCloses: bullishMacro,
      fiveMinuteCloses: bullishMicro,
      rawCandles: bullishCandles,
    });
    expect(decision.status).toBe('APPROVED_WITHOUT_HISTORY');
    expect(decision.direction).toBe('LONG_ONLY');
    expect(decision.patternDocumentId).toBeString();
    expect(memory.committed).toEqual([expect.objectContaining({ pair: 'EUR/USD' })]);
  });

  test('blocks candidates when trained stop-outs meet the threshold', async () => {
    const memory = new FakePatternMemory();
    memory.matches = [
      { id: 'one', metadata: { isTrained: true, exitReason: 'STOP_LOSS' } },
      { id: 'two', metadata: { isTrained: true, exitReason: 'STOP_LOSS' } },
      { id: 'three', metadata: { isTrained: true, exitReason: 'TAKE_PROFIT' } },
    ];
    const decision = await new HighActivityStrategyAdvisor(memory).evaluate({
      pair: 'EUR/USD',
      oneHourCloses: bullishMacro,
      fiveMinuteCloses: bullishMicro,
      rawCandles: bullishCandles,
    });
    expect(decision.status).toBe('BLOCKED_BY_HISTORY');
    expect(decision.historicalStopOutRate).toBe(2 / 3);
    expect(memory.committed).toHaveLength(0);
  });

  test('passes closed outcomes to pattern memory', async () => {
    const memory = new FakePatternMemory();
    const outcome = {
      exitReason: 'TAKE_PROFIT',
      netProfitUsd: 125,
      grossPips: 20,
    };
    expect(await new HighActivityStrategyAdvisor(memory).updateOutcome('doc-1', outcome))
      .toBe(true);
    expect(memory.outcomes).toEqual([{ id: 'doc-1', outcome }]);
  });
});