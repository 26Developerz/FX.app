import { DeferredStoragePipeline } from './deferred-storage-pipeline.js';

export interface ReconciledMetricsScorecard {
  sampleSize: number;
  reconciledAccuracyPercentage: number | null;
  totalGrossPipsGained: number;
  profitFactorRatio: number | null;
  status: 'RECONCILED_ACCURACY_CALCULATED' | 'NO_COMPLETED_SAMPLES_AVAILABLE';
}

export interface ConfigurationProfileLog {
  vectorSpace: 'COSINE_AND_L2' | 'NOT_CONFIGURED';
  isUngatedCoreActive: false;
  precisionStatus: 'PENDING_CONFUSION_MATRIX_CONTRACT';
  macroIndicatorFilter: string;
  microTriggerTimeframe: string;
}

export interface DeferredTradeOutcome {
  grossPips: number;
  netProfitUsd: number;
}

function finiteMetric(value: unknown): number | null {
  const numericValue = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numericValue) ? numericValue : null;
}

export class StructuralAnalyticsAdvisor {
  static getDeferredTradeOutcomes(): DeferredTradeOutcome[] {
    return DeferredStoragePipeline.getDeferredQueueSnapshot().flatMap((record) => {
      if (record.metrics.originModule !== 'TRADE_HISTORY') return [];
      const grossPips = finiteMetric(record.metrics.grossPips);
      const netProfitUsd = finiteMetric(record.metrics.netProfitUsd);
      return grossPips === null || netProfitUsd === null
        ? []
        : [{ grossPips, netProfitUsd }];
    });
  }

  static calculateReconciledAccuracy(
    outcomes = this.getDeferredTradeOutcomes()
  ): ReconciledMetricsScorecard {
    if (outcomes.length === 0) {
      return {
        sampleSize: 0,
        reconciledAccuracyPercentage: null,
        totalGrossPipsGained: 0,
        profitFactorRatio: null,
        status: 'NO_COMPLETED_SAMPLES_AVAILABLE',
      };
    }

    const profitableTrades = outcomes.filter(({ netProfitUsd }) => netProfitUsd > 0);
    const grossWins = profitableTrades.reduce(
      (total, { netProfitUsd }) => total + netProfitUsd,
      0
    );
    const grossLosses = outcomes.reduce(
      (total, { netProfitUsd }) => total + (netProfitUsd < 0 ? Math.abs(netProfitUsd) : 0),
      0
    );

    return {
      sampleSize: outcomes.length,
      reconciledAccuracyPercentage: Number(
        ((profitableTrades.length / outcomes.length) * 100).toFixed(2)
      ),
      totalGrossPipsGained: Number(
        outcomes.reduce((total, { grossPips }) => total + grossPips, 0).toFixed(1)
      ),
      profitFactorRatio: grossLosses > 0
        ? Number((grossWins / grossLosses).toFixed(2))
        : null,
      status: 'RECONCILED_ACCURACY_CALCULATED',
    };
  }

  static queryActiveConfigurationState(chromaEnabled: boolean): ConfigurationProfileLog {
    return {
      vectorSpace: chromaEnabled ? 'COSINE_AND_L2' : 'NOT_CONFIGURED',
      isUngatedCoreActive: false,
      precisionStatus: 'PENDING_CONFUSION_MATRIX_CONTRACT',
      macroIndicatorFilter: '1-hour 200 EMA trend gate',
      microTriggerTimeframe: '5-minute 9/21 EMA and Heikin-Ashi signatures',
    };
  }
}