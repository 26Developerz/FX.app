import dashboard from './dashboard.js';

export type DeferredRecordSource =
  | 'TRADE_HISTORY'
  | 'EXECUTION_METRICS'
  | 'ERROR_LOG';

export interface DeferredLogContainer {
  permId: number;
  pair: string;
  metrics: Record<string, unknown> & { originModule: DeferredRecordSource };
  deferredAt: string;
}

const MAX_DEFERRED_RECORDS = 500;
const deferredMetricsQueue: DeferredLogContainer[] = [];

function normalizePair(pair: string): string {
  const compact = pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (compact === 'UNKNOWN') return compact;
  if (!/^[A-Z]{6}$/.test(compact)) throw new Error(`Invalid FX pair: ${pair}`);
  return `${compact.slice(0, 3)}/${compact.slice(3)}`;
}

export class DeferredStoragePipeline {
  static deferHistoricalRecord(
    permId: number,
    pair: string,
    payloadData: Record<string, unknown>,
    sourceComponent: DeferredRecordSource
  ): void {
    if (!Number.isSafeInteger(permId) || permId < 0) {
      throw new Error('Deferred record ID must be a non-negative safe integer');
    }
    const container: DeferredLogContainer = {
      permId,
      pair: normalizePair(pair),
      metrics: {
        ...payloadData,
        originModule: sourceComponent,
      },
      deferredAt: new Date().toISOString(),
    };

    deferredMetricsQueue.push(container);
    if (deferredMetricsQueue.length > MAX_DEFERRED_RECORDS) {
      const evicted = deferredMetricsQueue.shift();
      dashboard.logExecution(
        `[Data Reconciliation Overflow] Evicted deferred record ` +
        `${evicted?.permId ?? 'unknown'} after reaching ${MAX_DEFERRED_RECORDS} records.`,
        'ALERT'
      );
    }

    dashboard.logExecution(
      `[Data Reconciliation Deferred] Module: ${sourceComponent} | ` +
      `Asset: ${container.pair} (ID: ${permId}) retained in local RAM. ` +
      'PostgreSQL persistence will require reconciliation.',
      'WARN'
    );
  }

  static getDeferredQueueSnapshot(): DeferredLogContainer[] {
    return deferredMetricsQueue.map((record) => ({
      ...record,
      metrics: { ...record.metrics },
    }));
  }
}