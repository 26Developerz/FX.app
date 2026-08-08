import { describe, expect, test } from 'bun:test';
import { DynamicTrailingStopEngine } from '../src/services/dynamic-trailing-stop-engine';

describe('DynamicTrailingStopEngine', () => {
  test('tightens at configured profit milestones', () => {
    expect(DynamicTrailingStopEngine.calculateTightenedStopPips('EUR/USD', 7, 12)).toBe(12);
    expect(DynamicTrailingStopEngine.calculateTightenedStopPips('EUR/USD', 8, 12)).toBe(8);
    expect(DynamicTrailingStopEngine.calculateTightenedStopPips('EUR/USD', 15, 12)).toBe(6);
    expect(DynamicTrailingStopEngine.calculateTightenedStopPips('EUR/USD', 25, 12)).toBe(4);
  });

  test('never widens an already tighter trailing distance', () => {
    expect(DynamicTrailingStopEngine.calculateTightenedStopPips('USD/JPY', 8, 6)).toBe(6);
    expect(DynamicTrailingStopEngine.calculateTightenedStopPips('USD/JPY', 25, 3)).toBe(3);
  });

  test('rejects invalid input', () => {
    expect(() => DynamicTrailingStopEngine.calculateTightenedStopPips('EUR', 8, 12))
      .toThrow();
    expect(() => DynamicTrailingStopEngine.calculateTightenedStopPips('EUR/USD', 8, 0))
      .toThrow();
  });
});