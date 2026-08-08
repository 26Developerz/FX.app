import { describe, expect, test } from 'bun:test';
import { analyzeInstitutionalMarketStructure } from '../src/services/institutional-market-structure';
import type { RawCandle } from '../src/services/market-pattern-advisor';

const validatedPullbackFixture: RawCandle[] = [
  { open: 1.0840, high: 1.0850, low: 1.0830, close: 1.0842 },
  { open: 1.0842, high: 1.0849, low: 1.0832, close: 1.0845 },
  { open: 1.0845, high: 1.0850, low: 1.0835, close: 1.0841 },
  { open: 1.0841, high: 1.0848, low: 1.0830, close: 1.0844 },
  { open: 1.0844, high: 1.0850, low: 1.0831, close: 1.0840 },
  { open: 1.0840, high: 1.0847, low: 1.0833, close: 1.0846 },
  { open: 1.0846, high: 1.0849, low: 1.0834, close: 1.0843 },
  { open: 1.0843, high: 1.0850, low: 1.0832, close: 1.0845 },
  { open: 1.0852, high: 1.0868, low: 1.0850, close: 1.0862 },
  { open: 1.0862, high: 1.0875, low: 1.0855, close: 1.0871 },
  { open: 1.0871, high: 1.0888, low: 1.0865, close: 1.0882 },
  { open: 1.0882, high: 1.0895, low: 1.0875, close: 1.0890 },
  { open: 1.0890, high: 1.0892, low: 1.0868, close: 1.0872 },
  { open: 1.0872, high: 1.0878, low: 1.0858, close: 1.0861 },
  { open: 1.0861, high: 1.0870, low: 1.0851, close: 1.0865 },
];

const structural = Array.from({ length: 8 }, () => ({
  open: 7,
  high: 10,
  low: 5,
  close: 7.2,
}));
const neutralBreakoutWindow = Array.from({ length: 4 }, () => ({
  open: 7.5,
  high: 9,
  low: 6.5,
  close: 8,
}));

describe('analyzeInstitutionalMarketStructure', () => {
  test('returns neutral scales for insufficient depth', () => {
    expect(analyzeInstitutionalMarketStructure([])).toEqual({
      regime: 'INSUFFICIENT_DEPTH',
      actionBias: 'NEUTRAL',
      sizeScale: 1,
      takeProfitScale: 1,
      stopScale: 1,
      resistance: null,
      support: null,
      averageRange: null,
    });
  });

  test('detects resistance and support rejection zones', () => {
    const bridge = [
      { open: 8, high: 9, low: 7, close: 8.2 },
      { open: 8.2, high: 9, low: 7.2, close: 8.3 },
    ];
    const resistance = analyzeInstitutionalMarketStructure([
      ...structural,
      ...neutralBreakoutWindow,
      ...bridge,
      { open: 9.6, high: 9.95, low: 9.5, close: 9.8 },
    ]);
    expect(resistance.regime).toBe('STRUCTURE:RETESTING_RESISTANCE');
    expect(resistance.resistance).toBe(10);

    const support = analyzeInstitutionalMarketStructure([
      ...structural,
      ...neutralBreakoutWindow,
      ...bridge,
      { open: 5.4, high: 5.5, low: 5.05, close: 5.2 },
    ]);
    expect(support.regime).toBe('STRUCTURE:RETESTING_SUPPORT');
    expect(support.support).toBe(5);
  });

  test('detects a breakout from a non-overlapping historical boundary', () => {
    const analysis = analyzeInstitutionalMarketStructure(validatedPullbackFixture);
    expect(analysis.regime).toBe('STRUCTURE:BREAKOUT_PULLBACK_VALIDATED');
    expect(analysis.sizeScale).toBe(1.5);
  });

  test('gives exhaustion protection precedence over resistance retests', () => {
    const analysis = analyzeInstitutionalMarketStructure([
      ...structural,
      ...neutralBreakoutWindow,
      { open: 9.8, high: 10.2, low: 9.5, close: 9.9 },
      { open: 9.9, high: 10.3, low: 9.6, close: 10 },
      { open: 10, high: 10.5, low: 9.7, close: 10.1 },
    ]);
    expect(analysis.regime).toBe('STRUCTURE:BREAKOUT_FADEOUT_EXHAUSTION');
    expect(analysis.sizeScale).toBe(0);
  });

  test('rejects inconsistent OHLC values', () => {
    const candles = [...structural, ...neutralBreakoutWindow,
      ...Array.from({ length: 3 }, () => ({ open: 8, high: 7, low: 6, close: 8 }))];
    expect(analyzeInstitutionalMarketStructure(candles).regime)
      .toBe('INVALID_OHLC_DATA');
    expect(analyzeInstitutionalMarketStructure(candles).sizeScale).toBe(0);
  });
});