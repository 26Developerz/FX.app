import { describe, expect, test } from 'bun:test';
import type { IBKRConfig } from '../src/config/ibkr-config';
import { LiveExecutionCoordinator } from '../src/services/live-execution-coordinator';
import type { BrokerState, TradingSignal } from '../src/services/unified-execution-pipeline';

const signal: TradingSignal = {
  clientRequestId: 'request-1',
  intentId: '11111111-1111-4111-8111-111111111111',
  pair: 'EUR/USD',
  side: 'BUY',
  requestedPrice: 1.1,
  quantity: 10_000,
  exitPlan: { takeProfitPrice: 1.102, trailingAmount: 0.001 },
  lineage: {
    candidateId: '22222222-2222-4222-8222-222222222222',
    strategyRunId: '33333333-3333-4333-8333-333333333333',
    signalId: '44444444-4444-4444-8444-444444444444',
    snapshotId: '55555555-5555-4555-8555-555555555555',
    correlationId: '66666666-6666-4666-8666-666666666666',
  },
};

const brokerState: BrokerState = {
  connectedAccountId: '',
  accountClass: 'NON_LIVE',
  currentPositionNotionalUsd: 0,
  dailyLossUsd: 0,
  openOrderCount: 0,
  unresolvedOpenOrderMismatch: true,
  reconciliationEpoch: 'epoch-1',
  positionsReconciliationEpoch: '',
  openOrdersReconciliationEpoch: '',
  unresolvedCallbackGaps: true,
  accountValuesUpdatedAtMs: 0,
  accountValuesMaxAgeMs: 30_000,
  quoteUpdatedAtMs: 0,
  quoteMaxAgeMs: 2_000,
  nextValidIdSynchronized: false,
  marketDataHealthy: false,
  cancellationPathHealthy: false,
  killSwitchActive: true,
};

const disabledConfig: IBKRConfig = {
  expectedAccountClass: 'NON_LIVE',
  tradingEnabled: false,
  host: '127.0.0.1',
  port: 7497,
  clientId: 1,
  expectedLiveAccountId: null,
  connectionTimeoutMs: 10_000,
  deploymentHash: 'UNRELEASED',
};

describe('LiveExecutionCoordinator', () => {
  test('records authority-zero LIVE decisions durably without broker readiness or release', async () => {
    const observations: Array<Record<string, unknown>> = [];
    let submissions = 0;
    const coordinator = new LiveExecutionCoordinator(
      { async getState() { return { environment: 'LIVE', liveBoundaryCrossed: true, liveAuthority: 0 }; } },
      {
        async reserve() { return 'RESERVED'; },
        async get() { return undefined; },
        async adoptLegacyNonTerminalIntents() { throw new Error('not called'); },
        async transition() { throw new Error('not called'); },
      },
      {
        async recordLiveObservation(input) { observations.push(input); },
        async appendEvent() {},
      },
      {
        getBrokerState() { return brokerState; },
        async submitBracket() { submissions += 1; return { status: 'ACKNOWLEDGED', brokerOrderId: '1' }; },
      },
      disabledConfig,
      { async getAuthorization() { return undefined; } },
      {
        maxOrderNotionalUsd: 100_000,
        maxPositionNotionalUsd: 200_000,
        maxDailyLossUsd: 2_000,
        maxOpenOrders: 5,
      }
    );

    expect(await coordinator.execute(signal)).toEqual({ status: 'OBSERVATION_RECORDED' });
    expect(submissions).toBe(0);
    expect(observations).toHaveLength(1);
    expect((observations[0]?.identity as TradingSignal['lineage']).candidateId)
      .toBe(signal.lineage.candidateId);
    expect(observations[0]?.liveAuthority).toBe(0);
  });

  test('refuses execution before the irreversible LIVE boundary', async () => {
    const coordinator = new LiveExecutionCoordinator(
      { async getState() { return { environment: 'BACKTEST', liveBoundaryCrossed: false, liveAuthority: 0 }; } },
      {} as never,
      {} as never,
      {} as never,
      disabledConfig,
      { async getAuthorization() { return undefined; } },
      {} as never
    );
    expect(coordinator.execute(signal)).rejects.toThrow('irreversible boundary');
  });

  test('scales and durably reconciles positive-authority submission', async () => {
    const now = new Date('2026-08-07T12:00:00.000Z');
    const transitions: string[] = [];
    const events: string[] = [];
    let record = {
      accountId: 'U-LIVE',
      mode: 'LIVE' as const,
      intentId: signal.intentId,
      intent: { ...signal, notionalUsd: 11_000, transmit: false },
      state: 'RESERVED' as const,
      takeProfitAcknowledged: false,
      protectiveStopAcknowledged: false,
      version: 1,
      updatedAt: now,
    };
    let submittedQuantity = 0;
    const liveBrokerState: BrokerState = {
      ...brokerState,
      connectedAccountId: 'U-LIVE',
      accountClass: 'LIVE',
      unresolvedOpenOrderMismatch: false,
      positionsReconciliationEpoch: 'epoch-1',
      openOrdersReconciliationEpoch: 'epoch-1',
      unresolvedCallbackGaps: false,
      accountValuesUpdatedAtMs: now.getTime(),
      quoteUpdatedAtMs: now.getTime(),
      nextValidIdSynchronized: true,
      marketDataHealthy: true,
      cancellationPathHealthy: true,
      killSwitchActive: false,
    };
    const coordinator = new LiveExecutionCoordinator(
      { async getState() { return { environment: 'LIVE', liveBoundaryCrossed: true, liveAuthority: 0.25 }; } },
      {
        async reserve(reservation) {
          record = { ...record, intent: reservation.intent };
          return 'RESERVED';
        },
        async get() { return record; },
        async adoptLegacyNonTerminalIntents() { throw new Error('not called'); },
        async transition(current, nextState, identifiers = {}) {
          transitions.push(`${current.state}->${nextState}`);
          record = {
            ...record,
            ...identifiers,
            state: nextState,
            version: record.version + 1,
          } as typeof record;
          return record;
        },
      },
      {
        async recordLiveObservation() { throw new Error('not called'); },
        async appendEvent(input) { events.push(input.eventType); },
      },
      {
        getBrokerState() { return liveBrokerState; },
        async submitBracket(intent) {
          submittedQuantity = intent.quantity;
          return {
            status: 'ACKNOWLEDGED',
            brokerOrderId: '100',
            bracketOrderIds: { takeProfit: '101', protectiveStop: '102' },
          };
        },
      },
      {
        ...disabledConfig,
        expectedAccountClass: 'LIVE',
        tradingEnabled: true,
        expectedLiveAccountId: 'U-LIVE',
        deploymentHash: 'deployment-1',
      },
      {
        async getAuthorization() {
          return {
            issuedAtMs: now.getTime() - 1_000,
            expiresAtMs: now.getTime() + 60_000,
            deploymentHash: 'deployment-1',
            accountId: 'U-LIVE',
            source: 'separate-secret-store' as const,
          };
        },
      },
      {
        maxOrderNotionalUsd: 100_000,
        maxPositionNotionalUsd: 200_000,
        maxDailyLossUsd: 2_000,
        maxOpenOrders: 5,
      }
    );

    expect(await coordinator.execute(signal, now)).toEqual({
      status: 'SUBMITTED',
      brokerOrderId: '100',
    });
    expect(submittedQuantity).toBe(2_500);
    expect(transitions).toEqual([
      'RESERVED->SUBMITTING',
      'SUBMITTING->BROKER_ACKNOWLEDGED',
      'BROKER_ACKNOWLEDGED->WORKING',
      'WORKING->EXIT_PROTECTION_CONFIRMED',
    ]);
    expect(events).toEqual(['LIVE_SUBMISSION_REQUESTED', 'LIVE_SUBMISSION_ACKNOWLEDGED']);
  });

  test('adopts legacy nonterminal intents only after reconciled disabled transfer', async () => {
    let adoptedAccountId = '';
    let submissions = 0;
    const reconciledState: BrokerState = {
      ...brokerState,
      connectedAccountId: 'U-LIVE',
      accountClass: 'LIVE',
      unresolvedOpenOrderMismatch: false,
      positionsReconciliationEpoch: 'epoch-1',
      openOrdersReconciliationEpoch: 'epoch-1',
      unresolvedCallbackGaps: false,
      nextValidIdSynchronized: true,
      cancellationPathHealthy: true,
    };
    const coordinator = new LiveExecutionCoordinator(
      { async getState() { return { environment: 'LIVE', liveBoundaryCrossed: true, liveAuthority: 0 }; } },
      {
        async reserve() { throw new Error('not called'); },
        async get() { throw new Error('not called'); },
        async adoptLegacyNonTerminalIntents(accountId) {
          adoptedAccountId = accountId;
          return 3;
        },
        async transition() { throw new Error('not called'); },
      },
      {} as never,
      {
        getBrokerState() { return reconciledState; },
        async submitBracket() {
          submissions += 1;
          throw new Error('not called');
        },
      },
      {
        ...disabledConfig,
        expectedAccountClass: 'LIVE',
        expectedLiveAccountId: 'U-LIVE',
      },
      {} as never,
      {} as never
    );

    expect(await coordinator.adoptLegacyIntentOwnership('EUR/USD')).toBe(3);
    expect(adoptedAccountId).toBe('U-LIVE');
    expect(submissions).toBe(0);
  });

  test('blocks ownership adoption before broker reconciliation', async () => {
    let adoptionCalls = 0;
    const coordinator = new LiveExecutionCoordinator(
      { async getState() { return { environment: 'LIVE', liveBoundaryCrossed: true, liveAuthority: 0 }; } },
      {
        async reserve() { throw new Error('not called'); },
        async get() { throw new Error('not called'); },
        async adoptLegacyNonTerminalIntents() { adoptionCalls += 1; return 1; },
        async transition() { throw new Error('not called'); },
      },
      {} as never,
      { getBrokerState() { return brokerState; }, async submitBracket() { throw new Error('not called'); } },
      {
        ...disabledConfig,
        expectedAccountClass: 'LIVE',
        expectedLiveAccountId: 'U-LIVE',
      },
      {} as never,
      {} as never
    );

    expect(coordinator.adoptLegacyIntentOwnership('EUR/USD'))
      .rejects.toThrow('approved LIVE account');
    expect(adoptionCalls).toBe(0);
  });
});