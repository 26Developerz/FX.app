import { describe, expect, test } from 'bun:test';
import {
  buildPointInTimeSnapshot,
  createOpportunityIdentity,
} from '../src/services/opportunity-ledger';

describe('buildPointInTimeSnapshot', () => {
  test('copies and hashes decision-time features immutably', () => {
    const closes = Array.from({ length: 200 }, (_, index) => 1 + index / 10_000);
    const candles = Array.from({ length: 15 }, (_, index) => ({
      open: 1.1 + index / 10_000,
      high: 1.101 + index / 10_000,
      low: 1.099 + index / 10_000,
      close: 1.1005 + index / 10_000,
    }));
    const receivedAt = new Date('2026-08-05T10:00:00.000Z');
    const snapshot = buildPointInTimeSnapshot({
      identity: createOpportunityIdentity(),
      pair: 'EUR/USD',
      side: 'BUY',
      marketEventTime: receivedAt,
      receivedAt,
      decisionTime: new Date('2026-08-05T10:00:00.010Z'),
      bid: 1.1,
      ask: 1.1001,
      spreadPips: 1,
      atrPips: 8,
      structureRegime: 'STRUCTURE:NORMAL_REGIME',
      oneHourCloses: closes,
      fiveMinuteCandles: candles,
    });
    closes[0] = 99;
    candles[0].open = 99;

    expect(snapshot.featureVector[0]).not.toBe(99);
    expect(snapshot.featureVector[200]).not.toBe(99);
    expect(snapshot.featureHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(snapshot.configurationHash).toMatch(/^sha256:[a-f0-9]{64}$/);
  });
});