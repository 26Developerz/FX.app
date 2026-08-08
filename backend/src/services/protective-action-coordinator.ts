import { randomUUID } from 'node:crypto';
import type { IBKROrderStatusSnapshot } from './ibkr-client.js';
import type { BrokerSubmissionResult } from './unified-execution-pipeline.js';
import type { ExitPolicyDecision } from './unified-exit-policy.js';

export type BrokerActionKind = 'ENTRY' | 'CANCEL' | 'PROTECT' | 'CLOSE';
export type ProtectiveActionState =
  | 'REQUESTED'
  | 'ACKNOWLEDGED'
  | 'COMPLETED'
  | 'UNKNOWN'
  | 'RECONCILING'
  | 'FAILED';

export interface ProtectiveActionRecord {
  actionId: string;
  kind: Exclude<BrokerActionKind, 'ENTRY'>;
  positionLotId: string;
  causationId: string;
  correlationId: string;
  brokerOrderId?: string;
  permanentId?: string;
  requestedAt: Date;
  acknowledgedAt?: Date;
  completedAt?: Date;
  state: ProtectiveActionState;
  version: number;
}

export function authorityAllowsAction(
  action: BrokerActionKind,
  liveAuthority: number
): boolean {
  return action === 'ENTRY' ? liveAuthority > 0 : true;
}

const TRANSITIONS: Readonly<Record<ProtectiveActionState, ReadonlySet<ProtectiveActionState>>> = {
  REQUESTED: new Set(['ACKNOWLEDGED', 'UNKNOWN', 'FAILED']),
  ACKNOWLEDGED: new Set(['COMPLETED', 'UNKNOWN', 'FAILED']),
  UNKNOWN: new Set(['RECONCILING']),
  RECONCILING: new Set(['ACKNOWLEDGED', 'COMPLETED', 'FAILED']),
  COMPLETED: new Set(),
  FAILED: new Set(),
};

export function assertProtectiveActionTransition(
  current: ProtectiveActionState,
  next: ProtectiveActionState
): void {
  if (!TRANSITIONS[current].has(next)) {
    throw new Error(`Invalid protective action transition: ${current} -> ${next}`);
  }
}

export interface ProtectiveActionStore {
  create(record: ProtectiveActionRecord): Promise<ProtectiveActionRecord>;
  findByBrokerOrderId(brokerOrderId: number): Promise<ProtectiveActionRecord | undefined>;
  transition(
    record: ProtectiveActionRecord,
    nextState: ProtectiveActionState,
    facts?: { brokerOrderId?: string; permanentId?: string; occurredAt?: Date }
  ): Promise<ProtectiveActionRecord>;
}

interface ProtectiveBrokerPort {
  cancelOrder(orderId: number): void;
  closePosition(input: {
    instrument: string;
    positionQuantity: number;
    closeIntentId: string;
  }): Promise<BrokerSubmissionResult>;
}

interface ActionIdentity {
  positionLotId: string;
  causationId: string;
  correlationId: string;
}

export class ProtectiveActionCoordinator {
  constructor(
    private readonly store: ProtectiveActionStore,
    private readonly broker: ProtectiveBrokerPort
  ) {}

  async requestCancellation(
    input: ActionIdentity & { brokerOrderId: number },
    now = new Date()
  ): Promise<ProtectiveActionRecord> {
    let action = await this.create('CANCEL', input, now, String(input.brokerOrderId));
    try {
      this.broker.cancelOrder(input.brokerOrderId);
      return action;
    } catch (error) {
      action = await this.store.transition(action, 'FAILED', { occurredAt: now });
      throw error;
    }
  }

  async requestClose(
    input: ActionIdentity & { instrument: string; positionQuantity: number },
    now = new Date()
  ): Promise<ProtectiveActionRecord> {
    let action = await this.create('CLOSE', input, now);
    try {
      const result = await this.broker.closePosition({
        instrument: input.instrument,
        positionQuantity: input.positionQuantity,
        closeIntentId: action.actionId,
      });
      action = await this.store.transition(
        action,
        result.status === 'ACKNOWLEDGED' ? 'ACKNOWLEDGED' : 'UNKNOWN',
        {
          ...(result.brokerOrderId ? { brokerOrderId: result.brokerOrderId } : {}),
          occurredAt: now,
        }
      );
      return action;
    } catch (error) {
      await this.store.transition(action, 'UNKNOWN', { occurredAt: now });
      throw error;
    }
  }

  executeExitDecision(
    decision: ExitPolicyDecision,
    input: ActionIdentity & { instrument: string; positionQuantity: number },
    now = new Date()
  ): Promise<ProtectiveActionRecord | null> {
    if (decision.action !== 'CLOSE' && decision.action !== 'TAKE_PROFIT') {
      return Promise.resolve(null);
    }
    return this.requestClose(input, now);
  }

  recordProtectionAcknowledged(
    input: ActionIdentity & { brokerOrderId: number; permanentId?: number },
    now = new Date()
  ): Promise<ProtectiveActionRecord> {
    return this.create(
      'PROTECT',
      input,
      now,
      String(input.brokerOrderId),
      input.permanentId === undefined ? undefined : String(input.permanentId),
      'ACKNOWLEDGED'
    );
  }

  async onOrderStatus(status: IBKROrderStatusSnapshot): Promise<void> {
    let action = await this.store.findByBrokerOrderId(status.orderId);
    if (!action || action.state === 'COMPLETED' || action.state === 'FAILED') return;
    if (action.state === 'UNKNOWN') {
      action = await this.store.transition(action, 'RECONCILING', {
        permanentId: status.permanentId === null ? undefined : String(status.permanentId),
        occurredAt: new Date(status.updatedAt),
      });
    }
    const facts = {
      permanentId: status.permanentId === null ? undefined : String(status.permanentId),
      occurredAt: new Date(status.updatedAt),
    };
    if (status.status === 'Filled' || status.status === 'Cancelled') {
      await this.store.transition(action, 'COMPLETED', facts);
    } else if (
      ['PendingSubmit', 'PreSubmitted', 'Submitted'].includes(status.status) &&
      (action.state === 'REQUESTED' || action.state === 'RECONCILING')
    ) {
      await this.store.transition(action, 'ACKNOWLEDGED', facts);
    } else if (status.status === 'Inactive' || status.status === 'ApiCancelled') {
      await this.store.transition(action, 'FAILED', facts);
    }
  }

  private create(
    kind: ProtectiveActionRecord['kind'],
    identity: ActionIdentity,
    now: Date,
    brokerOrderId?: string,
    permanentId?: string,
    state: ProtectiveActionState = 'REQUESTED'
  ): Promise<ProtectiveActionRecord> {
    return this.store.create({
      actionId: randomUUID(),
      kind,
      ...identity,
      ...(brokerOrderId ? { brokerOrderId } : {}),
      ...(permanentId ? { permanentId } : {}),
      requestedAt: now,
      ...(state === 'ACKNOWLEDGED' ? { acknowledgedAt: now } : {}),
      state,
      version: 1,
    });
  }
}