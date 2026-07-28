import { describe, expect, test } from 'bun:test';
import {
  calculateFeeAdjustedBreakeven,
  calculateCushionedRiskLevels,
  calculateRiskLevels,
  calculateTightenedTrailingStop,
  formatSignedUnits,
  getEntryPrice,
  getExitPrice,
  getInstrumentQuoteCurrency,
  isOandaPriceTradeable,
  resolveFixedValueOrderUnits,
  resolveConservativeCrossRate,
  resolveOrderUnits,
  resolveQuoteToHomeConversionFactor,
  toSignedUnits,
} from '../src/services/trade-risk';

describe('universal trade terminology', () => {
  test('maps LONG and SHORT to signed broker units', () => {
    expect(toSignedUnits('LONG', 10)).toBe(10);
    expect(toSignedUnits('SHORT', 10)).toBe(-10);
    expect(formatSignedUnits('LONG', 0.001, 3)).toBe('0.001');
    expect(formatSignedUnits('SHORT', 0.001, 3)).toBe('-0.001');
  });

  test('uses ask to enter LONG, bid to enter SHORT, and opposite quotes to exit', () => {
    const quote = { bid: 99, ask: 101 };
    expect(getEntryPrice('LONG', quote)).toBe(101);
    expect(getEntryPrice('SHORT', quote)).toBe(99);
    expect(getExitPrice('LONG', quote)).toBe(99);
    expect(getExitPrice('SHORT', quote)).toBe(101);
  });
});

describe('OANDA trade-unit rules', () => {
  test('uses a fractional crypto minimum when no size is configured', () => {
    expect(
      resolveOrderUnits({
        configuredUnits: Number.NaN,
        minimumTradeSize: 0.0001,
        tradeUnitsPrecision: 4,
      })
    ).toBe(0.0001);
  });

  test('rounds configured units up to the broker precision', () => {
    expect(
      resolveOrderUnits({
        configuredUnits: 0.00101,
        minimumTradeSize: 0.0001,
        tradeUnitsPrecision: 4,
      })
    ).toBe(0.0011);
  });

  test('rejects units above order or position limits while treating zero as unlimited', () => {
    expect(
      resolveOrderUnits({
        configuredUnits: 2,
        minimumTradeSize: 0.01,
        tradeUnitsPrecision: 2,
        maximumOrderUnits: 1,
        maximumPositionSize: 0,
      })
    ).toBeNull();
  });
});

describe('fixed-value order sizing', () => {
  test('sizes USD-quoted units to a $100 order value', () => {
    expect(
      resolveFixedValueOrderUnits({
        targetHomeValue: 100,
        entryPrice: 2,
        quoteToHomeConversionFactor: 1,
        minimumTradeSize: 1,
        tradeUnitsPrecision: 0,
      })
    ).toBe(50);
  });

  test('converts quote notional into account-home currency and rounds down', () => {
    const units = resolveFixedValueOrderUnits({
      targetHomeValue: 100,
      entryPrice: 1.2345,
      quoteToHomeConversionFactor: 0.8,
      minimumTradeSize: 0.0001,
      tradeUnitsPrecision: 4,
    });

    expect(units).toBe(101.2555);
    expect(units! * 1.2345 * 0.8).toBeLessThanOrEqual(100);
  });

  test('rejects an order when broker minimum or maximum prevents $100 sizing', () => {
    expect(
      resolveFixedValueOrderUnits({
        targetHomeValue: 1,
        entryPrice: 100,
        quoteToHomeConversionFactor: 1,
        minimumTradeSize: 1,
        tradeUnitsPrecision: 0,
      })
    ).toBeNull();
    expect(
      resolveFixedValueOrderUnits({
        targetHomeValue: 100,
        entryPrice: 1,
        quoteToHomeConversionFactor: 1,
        minimumTradeSize: 1,
        tradeUnitsPrecision: 0,
        maximumOrderUnits: 50,
      })
    ).toBeNull();
  });

  test('uses the exact broker minimum when it remains inside the fixed cap', () => {
    expect(
      resolveFixedValueOrderUnits({
        targetHomeValue: 1,
        entryPrice: 2,
        quoteToHomeConversionFactor: 1,
        minimumTradeSize: 0.5,
        tradeUnitsPrecision: 1,
      })
    ).toBe(0.5);
  });
});

describe('OANDA quote-to-home conversion', () => {
  test('extracts standard and Paxos-style quote currencies', () => {
    expect(getInstrumentQuoteCurrency('CAD_JPY')).toBe('JPY');
    expect(getInstrumentQuoteCurrency('BTC_USD')).toBe('USD');
    expect(getInstrumentQuoteCurrency('BTC.SPOT.US')).toBe('USD');
    expect(getInstrumentQuoteCurrency('UNKNOWN')).toBeNull();
  });

  test('prefers the side-specific factor included with a price', () => {
    expect(
      resolveQuoteToHomeConversionFactor('EUR_NOK', 'USD', '0.095', [
        { currency: 'NOK', positionValue: '0.1' },
      ])
    ).toBe(0.095);
  });

  test('uses the v20 top-level position-value conversion for the quote currency', () => {
    expect(
      resolveQuoteToHomeConversionFactor('CAD_JPY', 'USD', undefined, [
        { currency: 'CAD', positionValue: '0.72' },
        { currency: 'JPY', positionValue: '0.0067' },
      ])
    ).toBe(0.0067);
  });

  test('uses one only when quote and account currencies match', () => {
    expect(
      resolveQuoteToHomeConversionFactor('EUR_USD', 'USD', undefined, undefined)
    ).toBe(1);
    expect(
      resolveQuoteToHomeConversionFactor('BTC_USD', 'USD', undefined, undefined)
    ).toBe(1);
    expect(
      resolveQuoteToHomeConversionFactor('EUR_NOK', 'USD', undefined, undefined)
    ).toBeNull();
  });

  test('uses conservative executable prices for manual cross rates', () => {
    expect(
      resolveConservativeCrossRate({ bid: 0.0066, ask: 0.0067 }, undefined)
    ).toBe(0.0067);
    expect(
      resolveConservativeCrossRate(undefined, { bid: 149, ask: 150 })
    ).toBeCloseTo(1 / 149);
    expect(resolveConservativeCrossRate(undefined, undefined)).toBeNull();
  });
});

describe('OANDA market availability', () => {
  test('allows tradeable prices and blocks maintenance or closed prices', () => {
    expect(isOandaPriceTradeable(true, 'tradeable')).toBe(true);
    expect(isOandaPriceTradeable(false, 'non-tradeable')).toBe(false);
    expect(isOandaPriceTradeable(true, 'invalid')).toBe(false);
  });
});

describe('fixed risk and reward', () => {
  test('places a 1% stop and 3% target for LONG', () => {
    expect(calculateRiskLevels('LONG', 100)).toEqual({
      stopLossPrice: 99,
      takeProfitPrice: 103,
    });
  });

  test('places a 1% stop and 3% target for SHORT', () => {
    expect(calculateRiskLevels('SHORT', 100)).toEqual({
      stopLossPrice: 101,
      takeProfitPrice: 97,
    });
  });
});

describe('broker-cushioned risk and reward', () => {
  test('keeps the default 1:3 profile when it already clears the broker minimum', () => {
    expect(calculateCushionedRiskLevels('LONG', 100, 0.5, 2)).toEqual({
      stopDistance: 1,
      stopLossPrice: 99,
      takeProfitPrice: 103,
    });
  });

  test('cushions above broker minimum and keeps 1:3 for both directions', () => {
    const longRisk = calculateCushionedRiskLevels('LONG', 100, 1.2, 2);
    const shortRisk = calculateCushionedRiskLevels('SHORT', 100, 1.2, 2);

    expect(longRisk.stopDistance).toBe(1.26);
    expect(longRisk.stopLossPrice).toBeCloseTo(98.74);
    expect(longRisk.takeProfitPrice).toBeCloseTo(103.78);
    expect(shortRisk.stopLossPrice).toBeCloseTo(101.26);
    expect(shortRisk.takeProfitPrice).toBeCloseTo(96.22);
  });
});

describe('fee-adjusted one-way trailing stop', () => {
  test('activates only above fee-adjusted LONG breakeven and never loosens', () => {
    expect(calculateFeeAdjustedBreakeven('LONG', 100, 0.001)).toBeCloseTo(100.1);
    expect(
      calculateTightenedTrailingStop('LONG', 100, 100, 99, 0.001)
    ).toBeNull();
    expect(
      calculateTightenedTrailingStop('LONG', 100, 100.1, 99, 0.001)
    ).toBeNull();
    expect(
      calculateTightenedTrailingStop('LONG', 100, 100.11, 99, 0.001)
    ).toBeCloseTo(100.1);
    expect(
      calculateTightenedTrailingStop('LONG', 100, 105, 103.96, 0.001)
    ).toBeNull();
    expect(
      calculateTightenedTrailingStop('LONG', 100, 103, 100.1, 0.001)
    ).toBeCloseTo(101.97);
  });

  test('activates only below fee-adjusted SHORT breakeven and never loosens', () => {
    expect(calculateFeeAdjustedBreakeven('SHORT', 100, 0.001)).toBeCloseTo(99.9);
    expect(
      calculateTightenedTrailingStop('SHORT', 100, 100, 101, 0.001)
    ).toBeNull();
    expect(
      calculateTightenedTrailingStop('SHORT', 100, 99.9, 101, 0.001)
    ).toBeNull();
    expect(
      calculateTightenedTrailingStop('SHORT', 100, 99.89, 101, 0.001)
    ).toBeCloseTo(99.9);
    expect(
      calculateTightenedTrailingStop('SHORT', 100, 95, 95.94, 0.001)
    ).toBeNull();
    expect(
      calculateTightenedTrailingStop('SHORT', 100, 97, 99.9, 0.001)
    ).toBeCloseTo(97.97);
  });
});