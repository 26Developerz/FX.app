import type { IBKROrderStatusSnapshot } from './ibkr-client.js';
import type { DurableIntentRecord, IntentState } from './durable-intent-store.js';

interface IntentReconciliationStore {
  findByBrokerOrderId(
    accountId: string,
    brokerOrderId: number
  ): Promise<DurableIntentRecord | undefined>;
  transition(
    record: DurableIntentRecord,
    nextState: IntentState,
    identifiers?: { permanentId?: string }
  ): Promise<DurableIntentRecord>;
  recordBrokerFact(
    record: DurableIntentRecord,
    identifiers: {
      permanentId?: string;
      takeProfitAcknowledged?: boolean;
      protectiveStopAcknowledged?: boolean;
    }
  ): Promise<DurableIntentRecord>;
}

const ACCEPTED_STATUSES = new Set(['PendingSubmit', 'PreSubmitted', 'Submitted']);
const TERMINAL_STATES = new Set<IntentState>(['CLOSED', 'CANCELLED', 'REJECTED', 'UNRESOLVED']);

export class BrokerIntentReconciler {
  constructor(
    private readonly accountId: string,
    private readonly store: IntentReconciliationStore
  ) {}

  async onOrderStatus(status: IBKROrderStatusSnapshot): Promise<void> {
    let record = await this.store.findByBrokerOrderId(this.accountId, status.orderId);
    if (!record || TERMINAL_STATES.has(record.state) || record.state === 'SUBMITTING') return;

    if (record.state === 'UNKNOWN') {
      record = await this.store.transition(record, 'RECONCILING');
    }

    const permanentId = status.permanentId === null ? undefined : String(status.permanentId);
    const isEntry = record.brokerOrderId === String(status.orderId);
    const isTakeProfit = record.takeProfitOrderId === String(status.orderId);
    const isProtectiveStop = record.protectiveStopOrderId === String(status.orderId);

    if (status.status === 'Inactive' || status.status === 'ApiCancelled') {
      if (isEntry && ['RECONCILING', 'BROKER_ACKNOWLEDGED', 'ACKNOWLEDGED'].includes(record.state)) {
        await this.store.transition(record, 'REJECTED', { permanentId });
      } else if (isTakeProfit || isProtectiveStop) {
        await this.store.transition(record, 'UNRESOLVED', { permanentId });
      }
      return;
    }

    if (status.status === 'Cancelled') {
      if (isEntry) await this.store.transition(record, 'CANCELLED', { permanentId });
      return;
    }

    if (ACCEPTED_STATUSES.has(status.status)) {
      record = await this.store.recordBrokerFact(record, {
        ...(isEntry && permanentId ? { permanentId } : {}),
        ...(isTakeProfit ? { takeProfitAcknowledged: true } : {}),
        ...(isProtectiveStop ? { protectiveStopAcknowledged: true } : {}),
      });
      if (record.state === 'RECONCILING') {
        record = await this.store.transition(record, 'BROKER_ACKNOWLEDGED', { permanentId });
      }
      if (isEntry && status.filled > 0 && status.remaining > 0) {
        if (record.state !== 'PARTIALLY_FILLED') {
          record = await this.store.transition(record, 'PARTIALLY_FILLED', { permanentId });
        }
      } else if (isEntry && ['BROKER_ACKNOWLEDGED', 'ACKNOWLEDGED'].includes(record.state)) {
        record = await this.store.transition(record, 'WORKING', { permanentId });
      }
      if (
        record.takeProfitAcknowledged &&
        record.protectiveStopAcknowledged &&
        ['BROKER_ACKNOWLEDGED', 'ACKNOWLEDGED', 'WORKING', 'PARTIALLY_FILLED', 'FILLED']
          .includes(record.state)
      ) {
        await this.store.transition(record, 'EXIT_PROTECTION_CONFIRMED');
      }
      return;
    }

    if (status.status === 'Filled') {
      if (record.state === 'RECONCILING') {
        record = await this.store.transition(record, 'BROKER_ACKNOWLEDGED', { permanentId });
      }
      if (isTakeProfit || isProtectiveStop) {
        if (!['FILLED', 'EXIT_PROTECTION_CONFIRMED'].includes(record.state)) {
          record = await this.store.transition(record, 'FILLED', { permanentId });
        }
        await this.store.transition(record, 'CLOSED', { permanentId });
        return;
      }
      if (isEntry && record.state !== 'FILLED') {
        await this.store.transition(record, 'FILLED', { permanentId });
      }
      return;
    }

  }
}