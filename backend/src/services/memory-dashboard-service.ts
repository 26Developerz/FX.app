import type { CounterfactualMetricsSummary } from './counterfactual-reconciliation-engine.js';

export type MemoryMetricStatus = 'MEASURED' | 'AWAITING_MEASURED_SAMPLES';

export interface MemoryMetric {
  label: string;
  value: number | null;
  status: MemoryMetricStatus;
}

export interface MemoryDashboardSection {
  id: 'trading_bot' | 'chromadb' | 'ai_helpers';
  title: string;
  status: 'ACTIVE' | 'NOT_CONFIGURED';
  sampleCount: number;
  metrics: MemoryMetric[];
  configurations: string[];
  facts?: Array<{ label: string; value: string }>;
}

export interface MemoryDashboardResponse {
  mode: 'BACKTEST' | 'LIVE';
  updatedAt: string;
  sections: MemoryDashboardSection[];
}

function percentage(value: number): number {
  return Number(Math.min(100, Math.max(0, value)).toFixed(1));
}

function pendingMetric(label: string): MemoryMetric {
  return { label, value: null, status: 'AWAITING_MEASURED_SAMPLES' };
}

export function buildMemoryDashboard(input: {
  realizedOutcomes: readonly (number | null)[];
  deferredOutcomes?: readonly { grossPips: number; netProfitUsd: number }[];
  chromaEnabled: boolean;
  counterfactualMetrics?: CounterfactualMetricsSummary;
  updatedAt?: string;
  mode?: 'BACKTEST' | 'LIVE';
}): MemoryDashboardResponse {
  const outcomes = input.realizedOutcomes.filter(
    (value): value is number => value !== null && Number.isFinite(value)
  );
  const deferredOutcomes = (input.deferredOutcomes || []).filter(
    ({ grossPips, netProfitUsd }) => Number.isFinite(grossPips) && Number.isFinite(netProfitUsd)
  );
  const allProfitOutcomes = [
    ...outcomes,
    ...deferredOutcomes.map(({ netProfitUsd }) => netProfitUsd),
  ];
  const accuracy = allProfitOutcomes.length > 0
    ? percentage(
      (allProfitOutcomes.filter((value) => value > 0).length / allProfitOutcomes.length) * 100
    )
    : null;
  const lossRate = allProfitOutcomes.length > 0
    ? percentage(
      (allProfitOutcomes.filter((value) => value < 0).length / allProfitOutcomes.length) * 100
    )
    : null;
  const netProfitUsd = allProfitOutcomes.reduce((total, outcome) => total + outcome, 0);
  const pnlStatus = allProfitOutcomes.length === 0
    ? 'PENDING'
    : netProfitUsd > 0
      ? 'PROFIT'
      : netProfitUsd < 0
        ? 'LOSS'
        : 'BREAKEVEN';
  const grossPips = deferredOutcomes.reduce((total, outcome) => total + outcome.grossPips, 0);
  const grossWins = deferredOutcomes.reduce(
    (total, outcome) => total + Math.max(outcome.netProfitUsd, 0),
    0
  );
  const grossLosses = deferredOutcomes.reduce(
    (total, outcome) => total + Math.abs(Math.min(outcome.netProfitUsd, 0)),
    0
  );
  const vetoMetrics = input.counterfactualMetrics;

  return {
    mode: input.mode ?? 'BACKTEST',
    updatedAt: input.updatedAt ?? new Date().toISOString(),
    sections: [
      {
        id: 'trading_bot',
        title: 'Trading Bot',
        status: 'ACTIVE',
        sampleCount: allProfitOutcomes.length,
        metrics: [
          pendingMetric('Intellectual'),
          accuracy === null
            ? pendingMetric('Accuracy')
            : { label: 'Accuracy', value: accuracy, status: 'MEASURED' },
          accuracy === null
            ? pendingMetric('Win rate')
            : { label: 'Win rate', value: accuracy, status: 'MEASURED' },
          lossRate === null
            ? pendingMetric('Loss rate')
            : { label: 'Loss rate', value: lossRate, status: 'MEASURED' },
          pendingMetric('Precision'),
        ],
        configurations: [
          'Interactive Brokers',
          '18 FX pairs',
          '1-hour + 5-minute',
          `${input.mode ?? 'BACKTEST'} observations`,
        ],
        facts: [
          {
            label: 'Net P&L (USD)',
            value: allProfitOutcomes.length > 0 ? netProfitUsd.toFixed(2) : 'Pending',
          },
          { label: 'P&L status', value: pnlStatus },
          { label: 'Deferred gross pips', value: grossPips.toFixed(1) },
          {
            label: 'Deferred profit factor',
            value: grossLosses > 0 ? (grossWins / grossLosses).toFixed(2) : 'Pending',
          },
        ],
      },
      {
        id: 'chromadb',
        title: 'ChromaDB Memory',
        status: input.chromaEnabled ? 'ACTIVE' : 'NOT_CONFIGURED',
        sampleCount: vetoMetrics?.resolvedObservations ?? 0,
        metrics: [
          pendingMetric('Intellectual'),
          pendingMetric('Accuracy'),
          vetoMetrics?.vetoPrecisionPercentage === null || !vetoMetrics
            ? pendingMetric('Precision')
            : {
              label: 'Precision',
              value: vetoMetrics.vetoPrecisionPercentage,
              status: 'MEASURED',
            },
        ],
        configurations: [
          'Macro event memory',
          'Execution analytics',
          'Order-book patterns',
          'Structural memory',
          input.chromaEnabled ? 'Cosine + L2 spaces' : 'ChromaDB pending configuration',
        ],
        facts: [
          {
            label: 'Veto results',
            value: vetoMetrics && vetoMetrics.totalObservations > 0 ? 'MEASURED' : 'PENDING',
          },
          {
            label: 'Proven vetoes',
            value: vetoMetrics ? String(vetoMetrics.provenVetoCount) : 'Pending',
          },
          {
            label: 'False veto rate',
            value: vetoMetrics?.falseVetoRatePercentage === null || !vetoMetrics
              ? 'Pending'
              : `${vetoMetrics.falseVetoRatePercentage.toFixed(1)}%`,
          },
          {
            label: 'Timeout rate',
            value: vetoMetrics?.timeoutRatePercentage === null || !vetoMetrics
              ? 'Pending'
              : `${vetoMetrics.timeoutRatePercentage.toFixed(1)}%`,
          },
        ],
      },
      {
        id: 'ai_helpers',
        title: 'Other AI Helpers',
        status: 'ACTIVE',
        sampleCount: 0,
        metrics: [
          pendingMetric('Accuracy'),
          pendingMetric('Precision'),
        ],
        configurations: [
          '1-hour 200 EMA trend gate',
          '5-minute 9/21 EMA alignment',
          '5-minute Heikin-Ashi signatures',
          'Wilder ATR',
          'Institutional structure 8/4/3',
          'Economic calendar context',
          'Level structural advisor',
        ],
      },
    ],
  };
}