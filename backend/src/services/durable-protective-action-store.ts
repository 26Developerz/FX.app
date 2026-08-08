import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import {
  assertProtectiveActionTransition,
  type ProtectiveActionRecord,
  type ProtectiveActionState,
  type ProtectiveActionStore,
} from './protective-action-coordinator.js';
import type { DurableIntentRecord } from './durable-intent-store.js';
import type { IBKRCommission, IBKRExecution } from './ibkr-client.js';

function mapAction(row: typeof schema.protectiveActions.$inferSelect): ProtectiveActionRecord {
  return {
    actionId: row.actionId,
    kind: row.kind as ProtectiveActionRecord['kind'],
    positionLotId: row.positionLotId,
    causationId: row.causationId,
    correlationId: row.correlationId,
    ...(row.brokerOrderId ? { brokerOrderId: row.brokerOrderId } : {}),
    ...(row.permanentId ? { permanentId: row.permanentId } : {}),
    requestedAt: row.requestedAt,
    ...(row.acknowledgedAt ? { acknowledgedAt: row.acknowledgedAt } : {}),
    ...(row.completedAt ? { completedAt: row.completedAt } : {}),
    state: row.state as ProtectiveActionState,
    version: row.version,
  };
}

export class DurableProtectiveActionStore implements ProtectiveActionStore {
  constructor(private readonly db: App['db']) {}

  async create(record: ProtectiveActionRecord): Promise<ProtectiveActionRecord> {
    const rows = await this.db.insert(schema.protectiveActions).values(record).returning();
    const row = rows[0];
    if (!row) throw new Error('Protective action was not durably created');
    return mapAction(row);
  }

  async findByBrokerOrderId(orderId: number): Promise<ProtectiveActionRecord | undefined> {
    const rows = await this.db.select().from(schema.protectiveActions)
      .where(eq(schema.protectiveActions.brokerOrderId, String(orderId))).limit(1);
    return rows[0] ? mapAction(rows[0]) : undefined;
  }

  async transition(
    record: ProtectiveActionRecord,
    nextState: ProtectiveActionState,
    facts: { brokerOrderId?: string; permanentId?: string; occurredAt?: Date } = {}
  ): Promise<ProtectiveActionRecord> {
    assertProtectiveActionTransition(record.state, nextState);
    const occurredAt = facts.occurredAt ?? new Date();
    const rows = await this.db.update(schema.protectiveActions).set({
      state: nextState,
      version: record.version + 1,
      updatedAt: occurredAt,
      ...(facts.brokerOrderId ? { brokerOrderId: facts.brokerOrderId } : {}),
      ...(facts.permanentId ? { permanentId: facts.permanentId } : {}),
      ...(nextState === 'ACKNOWLEDGED' ? { acknowledgedAt: occurredAt } : {}),
      ...(nextState === 'COMPLETED' ? { completedAt: occurredAt } : {}),
    }).where(and(
      eq(schema.protectiveActions.actionId, record.actionId),
      eq(schema.protectiveActions.state, record.state),
      eq(schema.protectiveActions.version, record.version)
    )).returning();
    const row = rows[0];
    if (!row) throw new Error('Protective action transition changed concurrently');
    return mapAction(row);
  }

  async recordEntryExecution(
    intent: DurableIntentRecord,
    execution: IBKRExecution,
    now = new Date()
  ): Promise<void> {
    if (
      !execution.executionId || execution.orderId === null ||
      intent.brokerOrderId !== String(execution.orderId)
    ) return;
    const positionLotId = randomUUID();
    const insertedLots = await this.db.insert(schema.positionLots).values({
      positionLotId,
      accountId: intent.accountId,
      intentId: intent.intentId,
      correlationId: intent.intent.lineage.correlationId,
      entryBrokerOrderId: String(execution.orderId),
      entryPermanentId: execution.permanentId === null ? null : String(execution.permanentId),
      entryExecutionId: execution.executionId,
      instrument: execution.instrument,
      quantity: execution.quantity,
      openedAt: execution.executedAt ? new Date(execution.executedAt) : now,
      updatedAt: now,
    }).onConflictDoNothing().returning({ positionLotId: schema.positionLots.positionLotId });
    const durablePositionLotId = insertedLots[0]?.positionLotId ?? (
      await this.db.select({ positionLotId: schema.positionLots.positionLotId })
        .from(schema.positionLots)
        .where(and(
          eq(schema.positionLots.accountId, intent.accountId),
          eq(schema.positionLots.intentId, intent.intentId)
        )).limit(1)
    )[0]?.positionLotId;
    if (!durablePositionLotId || !intent.protectiveStopOrderId) return;
    await this.db.insert(schema.protectiveActions).values({
      actionId: randomUUID(),
      kind: 'PROTECT',
      positionLotId: durablePositionLotId,
      causationId: execution.executionId,
      correlationId: intent.intent.lineage.correlationId,
      brokerOrderId: intent.protectiveStopOrderId,
      requestedAt: now,
      acknowledgedAt: intent.protectiveStopAcknowledged ? now : null,
      state: intent.protectiveStopAcknowledged ? 'ACKNOWLEDGED' : 'REQUESTED',
      updatedAt: now,
    }).onConflictDoNothing();
  }

  async recordRealizedOutcome(commission: IBKRCommission, now = new Date()): Promise<void> {
    if (!commission.executionId) return;
    const executions = await this.db.select().from(schema.brokerExecutions)
      .where(eq(schema.brokerExecutions.executionId, commission.executionId)).limit(1);
    const execution = executions[0];
    if (!execution?.orderId) return;
    const actions = await this.db.select().from(schema.protectiveActions)
      .where(eq(schema.protectiveActions.brokerOrderId, String(execution.orderId))).limit(1);
    const action = actions[0];
    if (!action || action.kind !== 'CLOSE' || action.state !== 'COMPLETED') return;
    await this.db.insert(schema.realizedExecutionOutcomes).values({
      realizedOutcomeId: randomUUID(),
      positionLotId: action.positionLotId,
      closeActionId: action.actionId,
      closeExecutionId: commission.executionId,
      commission: commission.commission,
      commissionCurrency: commission.currency,
      realizedPnl: commission.realizedPnl,
      completedAt: action.completedAt ?? now,
    }).onConflictDoNothing();
    await this.db.update(schema.positionLots).set({ closedAt: now, updatedAt: now })
      .where(eq(schema.positionLots.positionLotId, action.positionLotId));
  }
}