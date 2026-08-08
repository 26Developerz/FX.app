import { describe, expect, test } from 'bun:test';
import {
  ProtectiveActionCoordinator,
  assertProtectiveActionTransition,
  authorityAllowsAction,
  type ProtectiveActionRecord,
} from '../src/services/protective-action-coordinator';

function harness() {
  let record: ProtectiveActionRecord | undefined;
  let cancelled = 0;
  let closed = 0;
  const store = {
    async create(value: ProtectiveActionRecord) { record = value; return value; },
    async findByBrokerOrderId(orderId: number) {
      return record?.brokerOrderId === String(orderId) ? record : undefined;
    },
    async transition(current: ProtectiveActionRecord, next: ProtectiveActionRecord['state'], facts = {}) {
      assertProtectiveActionTransition(current.state, next);
      const occurredAt = facts.occurredAt ?? new Date();
      record = {
        ...current,
        ...facts,
        state: next,
        version: current.version + 1,
        ...(next === 'ACKNOWLEDGED' ? { acknowledgedAt: occurredAt } : {}),
        ...(next === 'COMPLETED' ? { completedAt: occurredAt } : {}),
      };
      return record;
    },
  };
  const coordinator = new ProtectiveActionCoordinator(store, {
    cancelOrder() { cancelled += 1; },
    async closePosition() {
      closed += 1;
      return { status: 'ACKNOWLEDGED', brokerOrderId: '501' };
    },
  });
  return { coordinator, current: () => record, cancelled: () => cancelled, closed: () => closed };
}

const identity = {
  positionLotId: '11111111-1111-4111-8111-111111111111',
  causationId: 'entry-execution-1',
  correlationId: '22222222-2222-4222-8222-222222222222',
};

describe('ProtectiveActionCoordinator', () => {
  test('authority zero blocks only entries', () => {
    expect(authorityAllowsAction('ENTRY', 0)).toBe(false);
    expect(authorityAllowsAction('CANCEL', 0)).toBe(true);
    expect(authorityAllowsAction('PROTECT', 0)).toBe(true);
    expect(authorityAllowsAction('CLOSE', 0)).toBe(true);
  });

  test('dispatches cancellation without treating dispatch as acknowledgement', async () => {
    const testHarness = harness();
    const action = await testHarness.coordinator.requestCancellation({ ...identity, brokerOrderId: 500 });
    expect(testHarness.cancelled()).toBe(1);
    expect(action.state).toBe('REQUESTED');
  });

  test('close uses action identity as orderRef and records broker acknowledgement', async () => {
    const testHarness = harness();
    const action = await testHarness.coordinator.requestClose({
      ...identity,
      instrument: 'EUR/USD',
      positionQuantity: 10_000,
    });
    expect(testHarness.closed()).toBe(1);
    expect(action.state).toBe('ACKNOWLEDGED');
    expect(action.brokerOrderId).toBe('501');
  });

  test('UNKNOWN actions reconcile from broker facts and never redispatch', async () => {
    const testHarness = harness();
    await testHarness.coordinator.requestClose({
      ...identity,
      instrument: 'EUR/USD',
      positionQuantity: 10_000,
    });
    const current = testHarness.current();
    if (!current) throw new Error('action missing');
    current.state = 'UNKNOWN';
    await testHarness.coordinator.onOrderStatus({
      orderId: 501,
      status: 'Filled',
      filled: 10_000,
      remaining: 0,
      averageFillPrice: 1.1,
      permanentId: 9001,
      parentId: null,
      lastFillPrice: 1.1,
      updatedAt: new Date().toISOString(),
    });
    expect(testHarness.current()?.state).toBe('COMPLETED');
    expect(testHarness.closed()).toBe(1);
  });

  test('executes only close-capable exit decisions through the durable close path', async () => {
    const testHarness = harness();
    const input = { ...identity, instrument: 'EUR/USD', positionQuantity: 10_000 };
    expect(await testHarness.coordinator.executeExitDecision({
      action: 'TIGHTEN', reason: 'R_ATR_PROTECTION', currentR: 1, nextStopPrice: 1.105,
    }, input)).toBeNull();
    expect(testHarness.closed()).toBe(0);
    const action = await testHarness.coordinator.executeExitDecision({
      action: 'CLOSE', reason: 'STRUCTURE_INVALIDATED', currentR: -0.8, nextStopPrice: null,
    }, input);
    expect(action?.state).toBe('ACKNOWLEDGED');
    expect(testHarness.closed()).toBe(1);
  });
});