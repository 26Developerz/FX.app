import { randomUUID } from 'node:crypto';
import type { IBKRConfig } from '../config/ibkr-config.js';
import type { DurableIntentRecord } from './durable-intent-store.js';
import type { OpportunityEventType, OpportunityIdentity } from './opportunity-ledger.js';
import {
  assertReservedLiveSubmissionReady,
  processSignal,
  type ExecutionResult,
  type LiveReleaseAuthorization,
  type BrokerState,
  type BrokerSubmissionResult,
  type IntentReservation,
  type IntentReservationKey,
  type IntentReservationResult,
  type OrderIntent,
  type TradingSignal,
} from './unified-execution-pipeline.js';

interface EnvironmentPort {
  getState(): Promise<{
    environment: 'BACKTEST' | 'LIVE';
    liveBoundaryCrossed: boolean;
    liveAuthority: number;
  }>;
}

interface IntentStorePort {
  reserve(reservation: IntentReservation): Promise<IntentReservationResult>;
  get(reservation: IntentReservationKey): Promise<DurableIntentRecord | undefined>;
  adoptLegacyNonTerminalIntents(accountId: string): Promise<number>;
  transition(
    record: DurableIntentRecord,
    nextState: DurableIntentRecord['state'],
    identifiers?: {
      executionAttemptId?: string;
      brokerOrderId?: string;
      takeProfitOrderId?: string;
      protectiveStopOrderId?: string;
      permanentId?: string;
      orderRef?: string;
      takeProfitAcknowledged?: boolean;
      protectiveStopAcknowledged?: boolean;
    }
  ): Promise<DurableIntentRecord>;
}

interface OpportunityLedgerPort {
  recordLiveObservation(input: {
    identity: OpportunityIdentity;
    intentId: string;
    liveAuthority: number;
    clientRequestId: string;
    pair: string;
    side: 'BUY' | 'SELL';
    quantity: number;
    originalQuantity: number;
    notionalUsd: number;
    observedAt: Date;
  }): Promise<void>;
  appendEvent(input: {
    eventType: OpportunityEventType;
    identity: OpportunityIdentity;
    intentId?: string;
    snapshotPersisted?: boolean;
    payload: Readonly<Record<string, unknown>>;
    occurredAt?: Date;
  }): Promise<void>;
}

interface BrokerClientPort {
  getBrokerState(instrument: string): BrokerState;
  submitBracket(
    intent: OrderIntent,
    acknowledgementTimeoutMs?: number,
    executionAttemptId?: string
  ): Promise<BrokerSubmissionResult>;
}

export interface LiveExecutionLimits {
  maxOrderNotionalUsd: number;
  maxPositionNotionalUsd: number;
  maxDailyLossUsd: number;
  maxOpenOrders: number;
}

export interface LiveReleaseAuthority {
  getAuthorization(): Promise<LiveReleaseAuthorization | undefined>;
}

function identityFrom(intent: OrderIntent): OpportunityIdentity {
  return intent.lineage;
}

export class LiveExecutionCoordinator {
  constructor(
    private readonly environmentManager: EnvironmentPort,
    private readonly intentStore: IntentStorePort,
    private readonly opportunityLedger: OpportunityLedgerPort,
    private readonly brokerClient: BrokerClientPort,
    private readonly brokerConfig: IBKRConfig,
    private readonly releaseAuthority: LiveReleaseAuthority,
    private readonly limits: LiveExecutionLimits
  ) {}

  async execute(signal: TradingSignal, now = new Date()): Promise<ExecutionResult> {
    const environmentState = await this.environmentManager.getState();
    if (environmentState.environment !== 'LIVE' || !environmentState.liveBoundaryCrossed) {
      throw new Error('LIVE execution is unavailable before the irreversible boundary.');
    }
    const accountId = this.brokerConfig.expectedLiveAccountId ?? '';
    const authorization = await this.releaseAuthority.getAuthorization();
    return processSignal(signal, {
      environment: {
        mode: 'LIVE',
        liveAuthority: environmentState.liveAuthority,
        expectedAccountId: accountId,
        allowedAccountIds: new Set(accountId ? [accountId] : []),
        ...this.limits,
        transmissionEnabled: this.brokerConfig.expectedAccountClass === 'LIVE' &&
          this.brokerConfig.tradingEnabled,
        deploymentHash: this.brokerConfig.deploymentHash,
      },
      brokerState: this.brokerClient.getBrokerState(signal.pair),
      ...(authorization ? { liveReleaseAuthorization: authorization } : {}),
      intentReservationDurability: 'DURABLE',
      nowMs: now.getTime(),
      dependencies: {
        buildOrderIntent(input) {
          return Object.freeze({
            ...input,
            notionalUsd: input.requestedPrice * input.quantity,
            transmit: false,
          });
        },
        reserveIntent: (reservation) => this.intentStore.reserve(reservation),
        async savePreview() {
          throw new Error('LIVE execution does not own BACKTEST previews.');
        },
        enqueueObservationAudit: async ({
          intent,
          liveAuthority,
          originalQuantity,
          observedAt,
        }) => {
          await this.opportunityLedger.recordLiveObservation({
            identity: identityFrom(intent),
            intentId: intent.intentId,
            liveAuthority,
            clientRequestId: intent.clientRequestId,
            pair: intent.pair,
            side: intent.side,
            quantity: intent.quantity,
            originalQuantity,
            notionalUsd: intent.notionalUsd,
            observedAt,
          });
        },
        async simulate() {
          throw new Error('LIVE execution does not own BACKTEST simulation.');
        },
        submit: async (intent) => this.triggerReservedIntent(intent.intentId, now),
      },
    });
  }

  async adoptLegacyIntentOwnership(instrument: string): Promise<number> {
    if (this.brokerConfig.tradingEnabled) {
      throw new Error('Intent ownership transfer requires transmission to be disabled.');
    }
    const environmentState = await this.environmentManager.getState();
    if (environmentState.environment !== 'LIVE' || !environmentState.liveBoundaryCrossed) {
      throw new Error('Intent ownership transfer requires the irreversible LIVE boundary.');
    }
    const accountId = this.brokerConfig.expectedLiveAccountId ?? '';
    const brokerState = this.brokerClient.getBrokerState(instrument);
    if (
      !accountId ||
      this.brokerConfig.expectedAccountClass !== 'LIVE' ||
      brokerState.connectedAccountId !== accountId ||
      brokerState.accountClass !== 'LIVE'
    ) {
      throw new Error('Intent ownership transfer requires the approved LIVE account.');
    }
    if (
      brokerState.unresolvedOpenOrderMismatch ||
      brokerState.unresolvedCallbackGaps ||
      brokerState.positionsReconciliationEpoch !== brokerState.reconciliationEpoch ||
      brokerState.openOrdersReconciliationEpoch !== brokerState.reconciliationEpoch ||
      !brokerState.nextValidIdSynchronized ||
      !brokerState.cancellationPathHealthy
    ) {
      throw new Error('Intent ownership transfer requires complete broker reconciliation.');
    }
    return this.intentStore.adoptLegacyNonTerminalIntents(accountId);
  }

  async triggerReservedIntent(intentId: string, now = new Date()): Promise<BrokerSubmissionResult> {
    const accountId = this.brokerConfig.expectedLiveAccountId ?? '';
    const reserved = await this.intentStore.get({ accountId, mode: 'LIVE', intentId });
    if (!reserved || reserved.state !== 'RESERVED') {
      throw new Error('RESERVED_INTENT_NOT_FOUND');
    }
    const environmentState = await this.environmentManager.getState();
    const authorization = await this.releaseAuthority.getAuthorization();
    assertReservedLiveSubmissionReady(reserved.intent, {
      environment: {
        mode: 'LIVE',
        liveAuthority: environmentState.liveAuthority,
        expectedAccountId: accountId,
        allowedAccountIds: new Set(accountId ? [accountId] : []),
        ...this.limits,
        transmissionEnabled: this.brokerConfig.expectedAccountClass === 'LIVE' &&
          this.brokerConfig.tradingEnabled,
        deploymentHash: this.brokerConfig.deploymentHash,
      },
      brokerState: this.brokerClient.getBrokerState(reserved.intent.pair),
      ...(authorization ? { liveReleaseAuthorization: authorization } : {}),
      intentReservationDurability: 'DURABLE',
      dependencies: {} as never,
      nowMs: now.getTime(),
    });
    return this.submit(reserved.intent, now, environmentState.liveAuthority);
  }

  private async submit(intent: OrderIntent, now: Date, liveAuthority: number) {
    const reservation = {
      accountId: this.brokerConfig.expectedLiveAccountId ?? '',
      mode: 'LIVE' as const,
      intentId: intent.intentId,
    };
    const reserved = await this.intentStore.get(reservation);
    if (!reserved || reserved.state !== 'RESERVED') {
      throw new Error('LIVE intent is not durably reserved for submission.');
    }
    const executionAttemptId = randomUUID();
    let submitting: DurableIntentRecord = await this.intentStore.transition(
      reserved,
      'SUBMITTING',
      { executionAttemptId, orderRef: intent.intentId }
    );
    await this.opportunityLedger.appendEvent({
      eventType: 'LIVE_SUBMISSION_REQUESTED',
      identity: identityFrom(intent),
      intentId: intent.intentId,
      snapshotPersisted: true,
      occurredAt: now,
      payload: {
        executionAttemptId,
        liveAuthority,
        quantity: intent.quantity,
        notionalUsd: intent.notionalUsd,
        orderRef: intent.intentId,
      },
    });
    try {
      const result = await this.brokerClient.submitBracket(intent, 5_000, executionAttemptId);
      if (result.status === 'ACKNOWLEDGED') {
        submitting = await this.intentStore.transition(submitting, 'BROKER_ACKNOWLEDGED', {
          executionAttemptId,
          brokerOrderId: result.brokerOrderId,
          takeProfitOrderId: result.bracketOrderIds?.takeProfit,
          protectiveStopOrderId: result.bracketOrderIds?.protectiveStop,
          orderRef: intent.intentId,
          takeProfitAcknowledged: Boolean(result.bracketOrderIds?.takeProfit),
          protectiveStopAcknowledged: Boolean(result.bracketOrderIds?.protectiveStop),
        });
        if (result.bracketOrderIds) {
          submitting = await this.intentStore.transition(submitting, 'WORKING');
          submitting = await this.intentStore.transition(
            submitting,
            'EXIT_PROTECTION_CONFIRMED'
          );
        }
        await this.opportunityLedger.appendEvent({
          eventType: 'LIVE_SUBMISSION_ACKNOWLEDGED',
          identity: identityFrom(intent),
          intentId: intent.intentId,
          snapshotPersisted: true,
          payload: { executionAttemptId, brokerOrderId: result.brokerOrderId },
        });
        return result;
      }
      await this.intentStore.transition(submitting, 'UNKNOWN', {
        executionAttemptId,
        brokerOrderId: result.brokerOrderId,
        takeProfitOrderId: result.bracketOrderIds?.takeProfit,
        protectiveStopOrderId: result.bracketOrderIds?.protectiveStop,
      });
      await this.opportunityLedger.appendEvent({
        eventType: 'LIVE_SUBMISSION_UNKNOWN',
        identity: identityFrom(intent),
        intentId: intent.intentId,
        snapshotPersisted: true,
        payload: { executionAttemptId },
      });
      return result;
    } catch {
      await this.intentStore.transition(submitting, 'UNKNOWN', { executionAttemptId });
      await this.opportunityLedger.appendEvent({
        eventType: 'LIVE_SUBMISSION_UNKNOWN',
        identity: identityFrom(intent),
        intentId: intent.intentId,
        snapshotPersisted: true,
        payload: { executionAttemptId, transportException: true },
      });
      return { status: 'UNKNOWN' as const, executionAttemptId };
    }
  }
}