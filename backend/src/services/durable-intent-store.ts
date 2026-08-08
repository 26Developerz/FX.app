import { randomUUID } from 'node:crypto';
import { and, eq, notInArray, or, sql } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import type {
  IntentReservation,
  IntentReservationKey,
  IntentReservationResult,
} from './unified-execution-pipeline.js';

export type IntentState =
  | 'RESERVED'
  | 'SUBMITTING'
  | 'UNKNOWN'
  | 'RECONCILING'
  | 'BROKER_ACKNOWLEDGED'
  | 'WORKING'
  | 'EXIT_PROTECTION_CONFIRMED'
  | 'CLOSED'
  // Retained only while pre-migration rows are normalized.
  | 'ACKNOWLEDGED'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'CANCELLED'
  | 'REJECTED'
  | 'UNRESOLVED';

export const LEGACY_PAPER_EXECUTION_OWNER = 'LEGACY_PAPER_EXECUTOR';
export const LIVE_EXECUTION_OWNER = 'LIVE_EXECUTION_COORDINATOR';

const TERMINAL_INTENT_STATES: readonly IntentState[] = [
  'CLOSED',
  'CANCELLED',
  'REJECTED',
  'UNRESOLVED',
];

const ALLOWED_TRANSITIONS: Readonly<Record<IntentState, ReadonlySet<IntentState>>> = {
  RESERVED: new Set(['SUBMITTING', 'CANCELLED']),
  SUBMITTING: new Set(['BROKER_ACKNOWLEDGED', 'REJECTED', 'UNKNOWN']),
  UNKNOWN: new Set(['RECONCILING']),
  RECONCILING: new Set(['BROKER_ACKNOWLEDGED', 'CANCELLED', 'REJECTED', 'UNRESOLVED']),
  BROKER_ACKNOWLEDGED: new Set([
    'WORKING', 'PARTIALLY_FILLED', 'FILLED', 'EXIT_PROTECTION_CONFIRMED',
    'CANCELLED', 'REJECTED',
  ]),
  ACKNOWLEDGED: new Set([
    'WORKING', 'PARTIALLY_FILLED', 'FILLED', 'EXIT_PROTECTION_CONFIRMED',
    'CANCELLED', 'REJECTED',
  ]),
  WORKING: new Set([
    'PARTIALLY_FILLED', 'FILLED', 'EXIT_PROTECTION_CONFIRMED', 'CANCELLED', 'UNRESOLVED',
  ]),
  PARTIALLY_FILLED: new Set([
    'PARTIALLY_FILLED', 'FILLED', 'EXIT_PROTECTION_CONFIRMED', 'CANCELLED', 'UNRESOLVED',
  ]),
  FILLED: new Set(['EXIT_PROTECTION_CONFIRMED', 'CLOSED', 'UNRESOLVED']),
  EXIT_PROTECTION_CONFIRMED: new Set([
    'WORKING', 'PARTIALLY_FILLED', 'FILLED', 'CLOSED', 'CANCELLED', 'UNRESOLVED',
  ]),
  CLOSED: new Set(),
  CANCELLED: new Set(),
  REJECTED: new Set(),
  UNRESOLVED: new Set(),
};

export interface DurableIntentRecord extends IntentReservation {
  state: IntentState;
  executionOwnerId: string;
  previousExecutionOwnerId?: string;
  ownershipGeneration: number;
  ownershipTransferredAt?: Date;
  executionAttemptId?: string;
  brokerOrderId?: string;
  takeProfitOrderId?: string;
  protectiveStopOrderId?: string;
  permanentId?: string;
  orderRef?: string;
  takeProfitAcknowledged: boolean;
  protectiveStopAcknowledged: boolean;
  version: number;
  updatedAt: Date;
}

export function assertIntentTransition(current: IntentState, next: IntentState): void {
  if (!ALLOWED_TRANSITIONS[current].has(next)) {
    throw new Error(`Invalid intent transition: ${current} -> ${next}`);
  }
}

export class DurableIntentStore {
  constructor(
    private readonly db: App['db'],
    private readonly executionOwnerId = LIVE_EXECUTION_OWNER
  ) {}

  async reserve(reservation: IntentReservation): Promise<IntentReservationResult> {
    try {
      const inserted = await this.db.insert(schema.intentReservations).values({
        accountId: reservation.accountId,
        mode: reservation.mode,
        intentId: reservation.intentId,
        intentPayload: reservation.intent,
        clientRequestId: reservation.intent.clientRequestId,
        executionOwnerId: this.executionOwnerId,
        state: 'RESERVED',
      }).onConflictDoNothing().returning({ intentId: schema.intentReservations.intentId });
      return inserted.length === 1 ? 'RESERVED' : 'DUPLICATE';
    } catch {
      return 'UNKNOWN';
    }
  }

  async get(reservation: IntentReservationKey): Promise<DurableIntentRecord | undefined> {
    const rows = await this.db.select().from(schema.intentReservations).where(and(
      eq(schema.intentReservations.accountId, reservation.accountId),
      eq(schema.intentReservations.mode, reservation.mode),
      eq(schema.intentReservations.intentId, reservation.intentId),
      eq(schema.intentReservations.executionOwnerId, this.executionOwnerId)
    )).limit(1);
    const row = rows[0];
    if (!row) return undefined;
    if (!row.intentPayload) {
      throw new Error('Reserved intent has no immutable economic payload');
    }
    return {
      accountId: row.accountId,
      mode: row.mode as IntentReservation['mode'],
      intentId: row.intentId,
      intent: Object.freeze({
        ...row.intentPayload,
        exitPlan: Object.freeze({ ...row.intentPayload.exitPlan }),
        lineage: Object.freeze({ ...row.intentPayload.lineage }),
      }),
      state: row.state as IntentState,
      executionOwnerId: row.executionOwnerId,
      ...(row.previousExecutionOwnerId
        ? { previousExecutionOwnerId: row.previousExecutionOwnerId }
        : {}),
      ownershipGeneration: row.ownershipGeneration,
      ...(row.ownershipTransferredAt
        ? { ownershipTransferredAt: row.ownershipTransferredAt }
        : {}),
      ...(row.executionAttemptId ? { executionAttemptId: row.executionAttemptId } : {}),
      ...(row.brokerOrderId ? { brokerOrderId: row.brokerOrderId } : {}),
      ...(row.takeProfitOrderId ? { takeProfitOrderId: row.takeProfitOrderId } : {}),
      ...(row.protectiveStopOrderId ? { protectiveStopOrderId: row.protectiveStopOrderId } : {}),
      ...(row.permanentId ? { permanentId: row.permanentId } : {}),
      ...(row.orderRef ? { orderRef: row.orderRef } : {}),
      takeProfitAcknowledged: row.takeProfitAcknowledged,
      protectiveStopAcknowledged: row.protectiveStopAcknowledged,
      version: row.version,
      updatedAt: row.updatedAt,
    };
  }

  async transition(
    record: DurableIntentRecord,
    nextState: IntentState,
    identifiers: {
      executionAttemptId?: string;
      brokerOrderId?: string;
      takeProfitOrderId?: string;
      protectiveStopOrderId?: string;
      permanentId?: string;
      orderRef?: string;
      takeProfitAcknowledged?: boolean;
      protectiveStopAcknowledged?: boolean;
    } = {}
  ): Promise<DurableIntentRecord> {
    assertIntentTransition(record.state, nextState);
    const rows = await this.db.update(schema.intentReservations).set({
      state: nextState,
      version: record.version + 1,
      updatedAt: new Date(),
      ...identifiers,
    }).where(and(
      eq(schema.intentReservations.accountId, record.accountId),
      eq(schema.intentReservations.mode, record.mode),
      eq(schema.intentReservations.intentId, record.intentId),
      eq(schema.intentReservations.executionOwnerId, this.executionOwnerId),
      eq(schema.intentReservations.state, record.state),
      eq(schema.intentReservations.version, record.version)
    )).returning();
    if (rows.length !== 1) {
      throw new Error('Intent transition blocked: durable state changed concurrently');
    }
    const updated = await this.get(record);
    if (!updated) throw new Error('Intent transition failed to reload durable state');
    return updated;
  }

  async findByBrokerOrderId(
    accountId: string,
    brokerOrderId: number
  ): Promise<DurableIntentRecord | undefined> {
    const value = String(brokerOrderId);
    const rows = await this.db.select().from(schema.intentReservations).where(and(
      eq(schema.intentReservations.accountId, accountId),
      eq(schema.intentReservations.mode, 'LIVE'),
      eq(schema.intentReservations.executionOwnerId, this.executionOwnerId),
      or(
        eq(schema.intentReservations.brokerOrderId, value),
        eq(schema.intentReservations.takeProfitOrderId, value),
        eq(schema.intentReservations.protectiveStopOrderId, value)
      )
    )).limit(1);
    const row = rows[0];
    if (!row) return undefined;
    return this.get({
      accountId: row.accountId,
      mode: 'LIVE',
      intentId: row.intentId,
    });
  }

  async recordBrokerFact(
    record: DurableIntentRecord,
    identifiers: {
      permanentId?: string;
      takeProfitAcknowledged?: boolean;
      protectiveStopAcknowledged?: boolean;
    }
  ): Promise<DurableIntentRecord> {
    const rows = await this.db.update(schema.intentReservations).set({
      version: record.version + 1,
      updatedAt: new Date(),
      ...identifiers,
    }).where(and(
      eq(schema.intentReservations.accountId, record.accountId),
      eq(schema.intentReservations.mode, record.mode),
      eq(schema.intentReservations.intentId, record.intentId),
      eq(schema.intentReservations.executionOwnerId, this.executionOwnerId),
      eq(schema.intentReservations.state, record.state),
      eq(schema.intentReservations.version, record.version)
    )).returning({ intentId: schema.intentReservations.intentId });
    if (rows.length !== 1) {
      throw new Error('Broker fact blocked: durable state changed concurrently');
    }
    const updated = await this.get(record);
    if (!updated) throw new Error('Broker fact failed to reload durable state');
    return updated;
  }

  async adoptLegacyNonTerminalIntents(accountId: string): Promise<number> {
    if (!accountId.trim()) throw new Error('Intent ownership transfer requires an account ID');
    if (this.executionOwnerId === LEGACY_PAPER_EXECUTION_OWNER) {
      throw new Error('Legacy execution owner cannot adopt its own intents');
    }

    return this.db.transaction(async (transaction) => {
      const candidates = await transaction.select({
        intentId: schema.intentReservations.intentId,
        state: schema.intentReservations.state,
        version: schema.intentReservations.version,
      }).from(schema.intentReservations).where(and(
        eq(schema.intentReservations.accountId, accountId),
        eq(schema.intentReservations.mode, 'LIVE'),
        eq(schema.intentReservations.executionOwnerId, LEGACY_PAPER_EXECUTION_OWNER),
        eq(schema.intentReservations.ownershipGeneration, 0),
        notInArray(schema.intentReservations.state, [...TERMINAL_INTENT_STATES])
      ));
      if (candidates.length === 0) return 0;

      const transferredAt = new Date();
      const transferred = await transaction.update(schema.intentReservations).set({
        previousExecutionOwnerId: LEGACY_PAPER_EXECUTION_OWNER,
        executionOwnerId: this.executionOwnerId,
        ownershipGeneration: sql`${schema.intentReservations.ownershipGeneration} + 1`,
        ownershipTransferredAt: transferredAt,
        updatedAt: transferredAt,
      }).where(and(
        eq(schema.intentReservations.accountId, accountId),
        eq(schema.intentReservations.mode, 'LIVE'),
        eq(schema.intentReservations.executionOwnerId, LEGACY_PAPER_EXECUTION_OWNER),
        eq(schema.intentReservations.ownershipGeneration, 0),
        notInArray(schema.intentReservations.state, [...TERMINAL_INTENT_STATES])
      )).returning({ intentId: schema.intentReservations.intentId });
      if (transferred.length !== candidates.length) {
        throw new Error('Intent ownership transfer blocked by concurrent durable change');
      }

      await transaction.insert(schema.intentOwnershipTransfers).values(candidates.map((candidate) => ({
        transferId: randomUUID(),
        accountId,
        mode: 'LIVE',
        intentId: candidate.intentId,
        previousExecutionOwnerId: LEGACY_PAPER_EXECUTION_OWNER,
        executionOwnerId: this.executionOwnerId,
        ownershipGeneration: 1,
        stateAtTransfer: candidate.state,
        intentVersionAtTransfer: candidate.version,
        transferredAt,
      })));
      return transferred.length;
    });
  }
}