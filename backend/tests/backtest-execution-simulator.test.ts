import { describe, expect, test } from 'bun:test';
import { simulateBacktestExecution } from '../src/services/backtest-execution-simulator';
import type { OrderIntent } from '../src/services/unified-execution-pipeline';

const intent: OrderIntent = {
  clientRequestId: 'request-1',
  intentId: '11111111-1111-4111-8111-111111111111',
  pair: 'EUR/USD',
  side: 'BUY',
  requestedPrice: 1.1,
  quantity: 100_000,
  notionalUsd: 110_000,
  transmit: false,
  exitPlan: { takeProfitPrice: 1.102, trailingAmount: 0.001 },
  lineage: {
    candidateId: '22222222-2222-4222-8222-222222222222',
    strategyRunId: '33333333-3333-4333-8333-333333333333',
    signalId: '44444444-4444-4444-8444-444444444444',
    snapshotId: '55555555-5555-4555-8555-555555555555',
    correlationId: '66666666-6666-4666-8666-666666666666',
  },
};

const assumptions = {
  pipSize: 0.0001,
  slippagePips: 0.2,
  gapPips: 0,
  latencyMs: 100,
  rejectionProbability: 0,
  partialFillProbability: 0,
  cancellationProbability: 0,
  commissionUsdPerMillion: 20,
  financingUsdPerDay: 1,
};

describe('simulateBacktestExecution', () => {
  test('is seeded, applies friction, and resolves target chronologically', () => {
    const request = {
      runId: 'run-1',
      randomSeed: 42,
      intent,
      assumptions,
      marketPath: [
        { timestampMs: 1_000, bid: 1.0999, ask: 1.1 },
        { timestampMs: 1_100, bid: 1.1, ask: 1.1001 },
        { timestampMs: 2_000, bid: 1.1021, ask: 1.1022 },
      ],
    };
    const first = simulateBacktestExecution(request);
    expect(simulateBacktestExecution(request)).toEqual(first);
    expect(first.entryPrice).toBeCloseTo(1.10012, 8);
    expect(first.exitReason).toBe('TAKE_PROFIT');
    expect(first.commissionUsd).toBeGreaterThan(0);
    expect(first.netProfitUsd).toBeLessThan((1.102 - 1.10012) * 100_000);
  });

  test('models deterministic rejection and partial fills', () => {
    const marketPath = [
      { timestampMs: 1_000, bid: 1.0999, ask: 1.1 },
      { timestampMs: 1_100, bid: 1.1, ask: 1.1001 },
    ];
    expect(simulateBacktestExecution({
      runId: 'rejected', randomSeed: 1, intent, marketPath,
      assumptions: { ...assumptions, rejectionProbability: 1 },
    }).status).toBe('REJECTED');
    const partial = simulateBacktestExecution({
      runId: 'partial', randomSeed: 1, intent, marketPath,
      assumptions: { ...assumptions, partialFillProbability: 1 },
    });
    expect(partial.status).toBe('PARTIALLY_FILLED');
    expect(partial.filledQuantity).toBe(50_000);
  });

  test('resolves an earlier stop before a later target', () => {
    const result = simulateBacktestExecution({
      runId: 'both-crossed',
      randomSeed: 7,
      intent,
      assumptions: { ...assumptions, latencyMs: 0 },
      marketPath: [
        { timestampMs: 1_000, bid: 1.1, ask: 1.1001 },
        { timestampMs: 2_000, bid: 1.098, ask: 1.0981 },
        { timestampMs: 3_000, bid: 1.103, ask: 1.1031 },
      ],
    });
    expect(result.exitReason).toBe('TRAILING_STOP');
  });
});