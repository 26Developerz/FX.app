import { describe, expect, test } from 'bun:test';
import { assessVmPressure } from '../src/scripts/check-vm-pressure';

describe('VM pressure gate', () => {
  test('allows work below disk and memory thresholds', () => {
    expect(assessVmPressure({ diskUsedRatio: 0.6, memoryAvailableRatio: 0.4 }))
      .toEqual({ allowLocalBacktest: true, reasons: [] });
  });

  test('blocks new local backtests without deleting data', () => {
    const result = assessVmPressure({ diskUsedRatio: 0.85, memoryAvailableRatio: 0.1 });
    expect(result.allowLocalBacktest).toBe(false);
    expect(result.reasons).toHaveLength(2);
  });
});