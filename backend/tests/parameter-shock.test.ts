import { describe, expect, test } from 'bun:test';
import {
  DynamicTrailingStopEngine,
  getLatestAtrAdvisoryWarning,
  type TrailingPositionContext,
} from '../src/services/dynamic-trailing-stop-engine';
import { analyzeInstitutionalMarketStructure } from '../src/services/institutional-market-structure';
import type { RawCandle } from '../src/services/market-pattern-advisor';

describe('native parameter shock and volatility reversal matrix', () => {
  test('recommends a wider paper cushion when ATR spikes by 300%', () => {
    const positionContext: TrailingPositionContext = {
      parentId: 8851,
      stopOrderId: 8852,
      pair: 'EUR/USD',
      direction: 'BUY',
      entryPrice: 1.08,
      baseAtr: 0.001,
      currentTrailingCushionPips: 20,
      highestProfitMilestonePips: 0,
      quantity: 100_000,
    };

    const assessment = DynamicTrailingStopEngine.evaluateDynamicCushion(
      5,
      positionContext,
      0.003
    );

    expect(assessment.shouldUpdate).toBe(false);
    expect(assessment.nextCushionPips).toBe(20);
    expect(assessment.recommendedAtrFloorPips).toBe(50);
    expect(assessment.advisoryWarning).toContain('VOLATILITY_SHOCK_DETECTED');
    expect(getLatestAtrAdvisoryWarning()).toBe(assessment.advisoryWarning!);
  });

  test('sets size scale to zero for breakout fadeout exhaustion without Chroma', () => {
    const candles: RawCandle[] = [
      ...Array.from({ length: 8 }, () => ({
        open: 1.084,
        high: 1.085,
        low: 1.083,
        close: 1.0842,
      })),
      ...Array.from({ length: 4 }, () => ({
        open: 1.084,
        high: 1.0848,
        low: 1.0835,
        close: 1.0845,
      })),
      ...Array.from({ length: 3 }, () => ({
        open: 1.0852,
        high: 1.0865,
        low: 1.0851,
        close: 1.0853,
      })),
    ];

    const profile = analyzeInstitutionalMarketStructure(candles);

    expect(profile.regime).toBe('STRUCTURE:BREAKOUT_FADEOUT_EXHAUSTION');
    expect(profile.sizeScale).toBe(0);
    expect(profile).not.toHaveProperty('chromaDocumentId');
  });
});