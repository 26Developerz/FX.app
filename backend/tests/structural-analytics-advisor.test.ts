import { describe, expect, test } from 'bun:test';
import { StructuralAnalyticsAdvisor } from '../src/services/structural-analytics-advisor';

describe('StructuralAnalyticsAdvisor', () => {
  test('calculates reconciled accuracy and profit factor from valid outcomes', () => {
    const scorecard = StructuralAnalyticsAdvisor.calculateReconciledAccuracy([
      { grossPips: 12.5, netProfitUsd: 125 },
      { grossPips: -6, netProfitUsd: -60 },
      { grossPips: 22.1, netProfitUsd: 221 },
    ]);

    expect(scorecard).toEqual({
      sampleSize: 3,
      reconciledAccuracyPercentage: 66.67,
      totalGrossPipsGained: 28.6,
      profitFactorRatio: 5.77,
      status: 'RECONCILED_ACCURACY_CALCULATED',
    });
  });

  test('returns null percentages when no samples or loss denominator exist', () => {
    expect(StructuralAnalyticsAdvisor.calculateReconciledAccuracy([]))
      .toMatchObject({
        sampleSize: 0,
        reconciledAccuracyPercentage: null,
        profitFactorRatio: null,
      });
    expect(StructuralAnalyticsAdvisor.calculateReconciledAccuracy([
      { grossPips: 10, netProfitUsd: 100 },
    ]).profitFactorRatio).toBeNull();
  });

  test('reports actual gated configuration without a precision percentage', () => {
    const profile = StructuralAnalyticsAdvisor.queryActiveConfigurationState(true);
    expect(profile).toMatchObject({
      vectorSpace: 'COSINE_AND_L2',
      isUngatedCoreActive: false,
      precisionStatus: 'PENDING_CONFUSION_MATRIX_CONTRACT',
      macroIndicatorFilter: '1-hour 200 EMA trend gate',
      microTriggerTimeframe: '5-minute 9/21 EMA and Heikin-Ashi signatures',
    });
    expect(profile).not.toHaveProperty('precisionPercentage');
  });
});