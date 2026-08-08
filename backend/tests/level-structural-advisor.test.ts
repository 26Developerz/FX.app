import { afterEach, describe, expect, test } from 'bun:test';
import {
  dynamicStructuralWalls,
  LevelStructuralAdvisor,
  passiveTrackedPositions,
  trackPassivePosition,
  updateStructuralWall,
} from '../src/services/level-structural-advisor';

afterEach(() => {
  for (const key of Object.keys(passiveTrackedPositions)) {
    delete passiveTrackedPositions[Number(key)];
  }
  for (const key of Object.keys(dynamicStructuralWalls)) {
    delete dynamicStructuralWalls[key];
  }
});

describe('LevelStructuralAdvisor', () => {
  test('recommends a long take-profit without mutating tracked state', () => {
    updateStructuralWall('GBP/USD', {
      resistance: 1.265,
      support: 1.251,
      atr: 0.002,
    });
    trackPassivePosition({
      parentId: 7001,
      takeProfitOrderId: 7002,
      pair: 'GBP/USD',
      direction: 'LONG',
      quantity: 50_000,
      entryPrice: 1.26,
    });

    const alerts = LevelStructuralAdvisor.evaluatePositionLevels('gbpusd', 1.2648);

    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      pair: 'GBP/USD',
      positionId: 7001,
      regimeState: 'APPROACHING_RESISTANCE_CEILING',
      advisoryAction: 'RECOMMEND_TAKE_PROFIT',
      targetLevel: 1.265,
      distancePips: 2,
    });
    expect(passiveTrackedPositions[7001]).toEqual(expect.objectContaining({
      quantity: 50_000,
      takeProfitOrderId: 7002,
    }));
  });

  test('supports JPY short walls and ignores positions outside the buffer', () => {
    updateStructuralWall('USD/JPY', {
      resistance: 151,
      support: 149.5,
      atr: 0.4,
    });
    trackPassivePosition({
      parentId: 8001,
      takeProfitOrderId: 8002,
      pair: 'USD/JPY',
      direction: 'SHORT',
      quantity: 25_000,
      entryPrice: 150.2,
    });

    expect(LevelStructuralAdvisor.evaluatePositionLevels('USD/JPY', 149.8))
      .toHaveLength(0);
    expect(LevelStructuralAdvisor.evaluatePositionLevels('USD/JPY', 149.53)[0])
      .toMatchObject({
        regimeState: 'APPROACHING_SUPPORT_FLOOR',
        distancePips: 3,
      });
  });

  test('rejects invalid market state inputs', () => {
    expect(() => updateStructuralWall('EUR/USD', {
      resistance: 1.08,
      support: 1.09,
      atr: 0.002,
    })).toThrow('Resistance must be above support');
    expect(() => LevelStructuralAdvisor.evaluatePositionLevels('EUR/USD', 0))
      .toThrow('Current market price must be positive');
  });
});