import { describe, expect, test } from 'bun:test';
import {
  processBacktestPreview,
  processSignal,
  type BrokerState,
  type ExecutionDependencies,
  type TradingContext,
  type TradingSignal,
} from '../src/services/unified-execution-pipeline';

const signal: TradingSignal = {
  clientRequestId: 'request-1',
  intentId: '11111111-1111-4111-8111-111111111111',
  pair: 'EUR/USD',
  side: 'BUY',
  requestedPrice: 1.1,
  quantity: 1_000,
  exitPlan: { takeProfitPrice: 1.102, trailingAmount: 0.001 },
  lineage: {
    candidateId: '22222222-2222-4222-8222-222222222222',
    strategyRunId: '33333333-3333-4333-8333-333333333333',
    signalId: '44444444-4444-4444-8444-444444444444',
    snapshotId: '55555555-5555-4555-8555-555555555555',
    correlationId: '66666666-6666-4666-8666-666666666666',
  },
};

function dependencies(submitStatus: 'ACKNOWLEDGED' | 'UNKNOWN' = 'ACKNOWLEDGED') {
  let submissions = 0;
  let observations = 0;
  let reservations = 0;
  let submittedQuantity: number | null = null;
  const value: ExecutionDependencies = {
    buildOrderIntent(input) {
      return { ...input, notionalUsd: input.requestedPrice * input.quantity, transmit: false };
    },
    reserveIntent: async () => {
      reservations += 1;
      return 'RESERVED';
    },
    async savePreview() { return { previewId: 'preview-1' }; },
    async enqueueObservationAudit(record) {
      expect(record.liveAuthority).toBe(0);
      expect(record.intent.lineage.candidateId).toBe(signal.lineage.candidateId);
      observations += 1;
    },
    async simulate() { return { orderId: 'simulation-1' }; },
    async submit(intent) {
      submissions += 1;
      submittedQuantity = intent.quantity;
      return submitStatus === 'ACKNOWLEDGED'
        ? { status: 'ACKNOWLEDGED', brokerOrderId: 'broker-1' }
        : { status: 'UNKNOWN', executionAttemptId: 'attempt-1' };
    },
  };
  return {
    value,
    get submissions() { return submissions; },
    get observations() { return observations; },
    get reservations() { return reservations; },
    get submittedQuantity() { return submittedQuantity; },
  };
}

function brokerState(): BrokerState {
  const now = Date.now();
  return {
    connectedAccountId: 'DU123',
    accountClass: 'LIVE',
    currentPositionNotionalUsd: 0,
    dailyLossUsd: 0,
    openOrderCount: 0,
    unresolvedOpenOrderMismatch: false,
    reconciliationEpoch: 'epoch-1',
    positionsReconciliationEpoch: 'epoch-1',
    openOrdersReconciliationEpoch: 'epoch-1',
    unresolvedCallbackGaps: false,
    accountValuesUpdatedAtMs: now,
    accountValuesMaxAgeMs: 30_000,
    quoteUpdatedAtMs: now,
    quoteMaxAgeMs: 2_000,
    nextValidIdSynchronized: true,
    marketDataHealthy: true,
    cancellationPathHealthy: true,
    killSwitchActive: false,
  };
}

function context(mode: 'BACKTEST' | 'LIVE', deps: ExecutionDependencies): TradingContext {
  return {
    environment: {
      mode,
      liveAuthority: mode === 'LIVE' ? 1 : 0,
      expectedAccountId: 'DU123',
      allowedAccountIds: new Set(['DU123']),
      maxOrderNotionalUsd: 10_000,
      maxPositionNotionalUsd: 25_000,
      maxDailyLossUsd: 1_000,
      maxOpenOrders: 2,
      transmissionEnabled: mode === 'LIVE',
      deploymentHash: 'deployment-1',
    },
    ...(mode === 'LIVE' ? {
      brokerState: brokerState(),
      liveReleaseAuthorization: {
        issuedAtMs: Date.now() - 1_000,
        expiresAtMs: Date.now() + 60_000,
        deploymentHash: 'deployment-1',
        accountId: 'DU123',
        source: 'separate-secret-store' as const,
      },
    } : {}),
    intentReservationDurability: mode === 'LIVE' ? 'DURABLE' : 'PROCESS_LOCAL',
    dependencies: deps,
  };
}

describe('unified execution pipeline', () => {
  test('backtest preview saves the complete intent without submission', async () => {
    const deps = dependencies();
    expect(await processBacktestPreview(signal, context('BACKTEST', deps.value))).toEqual({
      status: 'PREVIEW_SAVED',
      previewId: 'preview-1',
    });
    expect(deps.submissions).toBe(0);
  });

  test('live rejects process-local reservation', async () => {
    const deps = dependencies();
    const live = context('LIVE', deps.value);
    live.intentReservationDurability = 'PROCESS_LOCAL';
    expect(processSignal(signal, live)).rejects.toThrow('durable intent reservation');
    expect(deps.submissions).toBe(0);
  });

  test('live readiness failure preserves the durable immutable reservation', async () => {
    const deps = dependencies();
    const live = context('LIVE', deps.value);
    live.brokerState!.quoteUpdatedAtMs = 0;
    expect(processSignal(signal, live)).rejects.toThrow('market quote is stale');
    expect(deps.reservations).toBe(1);
    expect(deps.submissions).toBe(0);
  });

  test('live authority zero records an observation without transmission', async () => {
    const deps = dependencies();
    const live = context('LIVE', deps.value);
    live.environment.liveAuthority = 0;
    live.environment.transmissionEnabled = false;
    delete live.liveReleaseAuthorization;
    expect(await processSignal(signal, live)).toEqual({ status: 'OBSERVATION_RECORDED' });
    expect(deps.observations).toBe(1);
    expect(deps.submissions).toBe(0);
  });

  test('positive live authority scales immutable intent quantity', async () => {
    const deps = dependencies();
    const live = context('LIVE', deps.value);
    live.environment.liveAuthority = 0.25;
    expect((await processSignal(signal, live)).status).toBe('SUBMITTED');
    expect(deps.submittedQuantity).toBe(250);
  });

  test('sub-unit live authority fails before durable reservation', async () => {
    const deps = dependencies();
    const live = context('LIVE', deps.value);
    live.environment.liveAuthority = 0.0001;
    expect(processSignal(signal, live)).rejects.toThrow('below one unit');
    expect(deps.reservations).toBe(0);
  });

  test('rejects invalid live authority', async () => {
    const deps = dependencies();
    const live = context('LIVE', deps.value);
    live.environment.liveAuthority = 1.01;
    expect(processSignal(signal, live)).rejects.toThrow('liveAuthority');
  });

  test('ambiguous live submission enters reconciliation without retry', async () => {
    const deps = dependencies('UNKNOWN');
    expect(await processSignal(signal, context('LIVE', deps.value))).toEqual({
      status: 'RECONCILIATION_REQUIRED',
      executionAttemptId: 'attempt-1',
    });
    expect(deps.submissions).toBe(1);
  });
});