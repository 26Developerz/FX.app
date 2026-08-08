import { describe, expect, test } from 'bun:test';
import { BrokerIntentReconciler } from '../src/services/broker-intent-reconciler';
import { assertIntentTransition, type DurableIntentRecord } from '../src/services/durable-intent-store';
import type { IBKROrderStatusSnapshot } from '../src/services/ibkr-client';

function status(orderId: number, value: string, filled = 0, remaining = 10_000) {
  return {
    orderId,
    status: value,
    filled,
    remaining,
    averageFillPrice: 0,
    permanentId: orderId + 1_000,
    parentId: orderId === 100 ? null : 100,
    lastFillPrice: null,
    updatedAt: new Date().toISOString(),
  } satisfies IBKROrderStatusSnapshot;
}

function makeHarness(initialState: DurableIntentRecord['state']) {
  let record: DurableIntentRecord = {
    accountId: 'U-LIVE', mode: 'LIVE', intentId: '11111111-1111-4111-8111-111111111111',
    state: initialState, executionAttemptId: 'attempt-1', brokerOrderId: '100',
    takeProfitOrderId: '101', protectiveStopOrderId: '102', orderRef: 'intent-1',
    takeProfitAcknowledged: false, protectiveStopAcknowledged: false,
    version: 1, updatedAt: new Date(),
  };
  const transitions: string[] = [];
  const store = {
    async findByBrokerOrderId(_accountId: string, orderId: number) {
      return ['100', '101', '102'].includes(String(orderId)) ? record : undefined;
    },
    async transition(current: DurableIntentRecord, next: DurableIntentRecord['state']) {
      assertIntentTransition(current.state, next);
      transitions.push(`${current.state}->${next}`);
      record = { ...current, state: next, version: current.version + 1 };
      return record;
    },
    async recordBrokerFact(current: DurableIntentRecord, facts: Partial<DurableIntentRecord>) {
      record = { ...current, ...facts, version: current.version + 1 };
      return record;
    },
  };
  return {
    reconciler: new BrokerIntentReconciler('U-LIVE', store),
    transitions,
    current: () => record,
  };
}

describe('BrokerIntentReconciler', () => {
  test('resolves UNKNOWN through RECONCILING without resubmission', async () => {
    const harness = makeHarness('UNKNOWN');
    await harness.reconciler.onOrderStatus(status(100, 'Submitted'));
    expect(harness.transitions).toEqual([
      'UNKNOWN->RECONCILING',
      'RECONCILING->BROKER_ACKNOWLEDGED',
      'BROKER_ACKNOWLEDGED->WORKING',
    ]);
  });

  test('requires both exit legs before confirming protection', async () => {
    const harness = makeHarness('BROKER_ACKNOWLEDGED');
    await harness.reconciler.onOrderStatus(status(101, 'PreSubmitted'));
    expect(harness.current().state).toBe('BROKER_ACKNOWLEDGED');
    await harness.reconciler.onOrderStatus(status(102, 'PreSubmitted'));
    expect(harness.current().state).toBe('EXIT_PROTECTION_CONFIRMED');
  });

  test('maps submitted fill counters to a partial fill', async () => {
    const harness = makeHarness('BROKER_ACKNOWLEDGED');
    await harness.reconciler.onOrderStatus(status(100, 'Submitted', 2_500, 7_500));
    expect(harness.current().state).toBe('PARTIALLY_FILLED');
  });

  test('resolves a late protective fill through reconciliation and closure', async () => {
    const harness = makeHarness('UNKNOWN');
    await harness.reconciler.onOrderStatus(status(102, 'Filled', 10_000, 0));
    expect(harness.transitions).toEqual([
      'UNKNOWN->RECONCILING',
      'RECONCILING->BROKER_ACKNOWLEDGED',
      'BROKER_ACKNOWLEDGED->FILLED',
      'FILLED->CLOSED',
    ]);
  });

  test('closes only from a protective child fill and ignores duplicates', async () => {
    const harness = makeHarness('BROKER_ACKNOWLEDGED');
    await harness.reconciler.onOrderStatus(status(101, 'PreSubmitted'));
    await harness.reconciler.onOrderStatus(status(102, 'PreSubmitted'));
    await harness.reconciler.onOrderStatus(status(102, 'Filled', 10_000, 0));
    await harness.reconciler.onOrderStatus(status(102, 'Filled', 10_000, 0));
    expect(harness.current().state).toBe('CLOSED');
    expect(harness.transitions.filter((value) => value.endsWith('->CLOSED'))).toHaveLength(1);
  });
});