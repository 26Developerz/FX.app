import { describe, expect, test } from 'bun:test';
import {
  calculatePortfolioExposureMultiplier,
  deriveUsdConversionRates,
} from '../src/services/portfolio-exposure-guard';

const rates = deriveUsdConversionRates({ EURUSD: 1.1, GBPUSD: 1.25, USDJPY: 150 });

describe('portfolio exposure guard', () => {
  test('derives direct and inverse USD conversion rates', () => {
    expect(rates.get('EUR')).toBeCloseTo(1.1);
    expect(rates.get('JPY')).toBeCloseTo(1 / 150);
  });

  test('reduces same-direction concentration and never increases size', () => {
    const multiplier = calculatePortfolioExposureMultiplier({
      current: [{ pair: 'EURUSD', side: 'BUY', quantity: 30_000, price: 1.1 }],
      proposed: { pair: 'EURGBP', side: 'BUY', quantity: 40_000, price: 0.88 },
      equityUsd: 100_000,
      maximumCurrencyExposureFraction: 0.5,
      usdRates: rates,
    });
    expect(multiplier).toBeCloseTo(17_000 / 44_000);
    expect(multiplier).toBeLessThanOrEqual(1);
  });

  test('does not penalize a proposed leg that reduces existing exposure', () => {
    expect(calculatePortfolioExposureMultiplier({
      current: [{ pair: 'EURUSD', side: 'BUY', quantity: 60_000, price: 1.1 }],
      proposed: { pair: 'EURUSD', side: 'SELL', quantity: 20_000, price: 1.1 },
      equityUsd: 100_000,
      maximumCurrencyExposureFraction: 0.5,
      usdRates: rates,
    })).toBe(1);
  });

  test('fails closed when a required conversion is unavailable', () => {
    expect(calculatePortfolioExposureMultiplier({
      current: [],
      proposed: { pair: 'AUDNZD', side: 'BUY', quantity: 10_000, price: 1.08 },
      equityUsd: 100_000,
      maximumCurrencyExposureFraction: 0.5,
      usdRates: rates,
    })).toBe(0);
  });
});