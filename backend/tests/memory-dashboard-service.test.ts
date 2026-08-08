import { describe, expect, test } from 'bun:test';
import { buildMemoryDashboard } from '../src/services/memory-dashboard-service';
import { summarizeCounterfactualResults } from '../src/services/counterfactual-reconciliation-engine';

describe('buildMemoryDashboard', () => {
  test('reports measured bot accuracy without inventing precision scores', () => {
    const dashboard = buildMemoryDashboard({
      realizedOutcomes: [20, -10, 5, 0, null],
      deferredOutcomes: [
        { grossPips: 10, netProfitUsd: 100 },
        { grossPips: -5, netProfitUsd: -50 },
      ],
      chromaEnabled: true,
      updatedAt: '2026-07-31T12:00:00.000Z',
    });
    const bot = dashboard.sections.find(({ id }) => id === 'trading_bot')!;
    const chroma = dashboard.sections.find(({ id }) => id === 'chromadb')!;

    expect(dashboard.mode).toBe('BACKTEST');
    expect(bot.sampleCount).toBe(6);
    expect(bot.metrics).toContainEqual({
      label: 'Accuracy',
      value: 50,
      status: 'MEASURED',
    });
    expect(bot.metrics).toContainEqual({
      label: 'Win rate',
      value: 50,
      status: 'MEASURED',
    });
    expect(bot.metrics).toContainEqual({
      label: 'Loss rate',
      value: 33.3,
      status: 'MEASURED',
    });
    expect(bot.metrics.find(({ label }) => label === 'Precision')?.value).toBeNull();
    expect(chroma.status).toBe('ACTIVE');
    expect(chroma.metrics.every(({ value }) => value === null)).toBe(true);
    expect(bot.facts).toContainEqual({ label: 'Deferred gross pips', value: '5.0' });
    expect(bot.facts).toContainEqual({ label: 'Net P&L (USD)', value: '65.00' });
    expect(bot.facts).toContainEqual({ label: 'P&L status', value: 'PROFIT' });
  });

  test('keeps all percentages pending before measured outcomes exist', () => {
    const dashboard = buildMemoryDashboard({
      realizedOutcomes: [],
      chromaEnabled: false,
    });
    expect(dashboard.sections[0].metrics.every(({ value }) => value === null)).toBe(true);
    expect(dashboard.sections[0].facts).toContainEqual({
      label: 'P&L status',
      value: 'PENDING',
    });
    expect(dashboard.sections[1].status).toBe('NOT_CONFIGURED');
    expect(dashboard.sections[1].facts).toContainEqual({
      label: 'Veto results',
      value: 'PENDING',
    });
  });

  test('shows measured Chroma veto precision from reconciled observations', () => {
    const dashboard = buildMemoryDashboard({
      realizedOutcomes: [],
      chromaEnabled: true,
      counterfactualMetrics: summarizeCounterfactualResults([
        {
          resolution: 'RESOLVED_STOP',
          vetoAccurate: true,
          falseVeto: false,
          simulatedGrossPips: -10,
          resolvedAt: null,
        },
        {
          resolution: 'RESOLVED_TARGET',
          vetoAccurate: false,
          falseVeto: true,
          simulatedGrossPips: 20,
          resolvedAt: null,
        },
      ]),
    });
    const chroma = dashboard.sections.find(({ id }) => id === 'chromadb')!;

    expect(chroma.sampleCount).toBe(2);
    expect(chroma.metrics).toContainEqual({
      label: 'Precision',
      value: 50,
      status: 'MEASURED',
    });
    expect(chroma.facts).toContainEqual({ label: 'Veto results', value: 'MEASURED' });
    expect(chroma.facts).toContainEqual({ label: 'False veto rate', value: '50.0%' });
  });
});