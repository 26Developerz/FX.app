import { describe, expect, test } from 'bun:test';
import { BrokerSymbolWrapper } from '../src/config/broker-symbol-wrapper';

describe('BrokerSymbolWrapper', () => {
  const universe = new BrokerSymbolWrapper();

  test('exposes 7 majors and 11 minors as Interactive Brokers FX symbols', () => {
    expect(universe.getMajors()).toHaveLength(7);
    expect(universe.getMinors()).toHaveLength(11);

    const combined = universe.getCombinedUniverse('flat');
    expect(combined).toHaveLength(18);
    expect(combined.every((symbol) => !symbol.includes('_'))).toBe(true);
    expect(combined).toContain('EURUSD');
    expect(combined).toContain('CADJPY');
  });

  test('normalizes broker variations and blocks assets outside the universe', () => {
    expect(universe.analyzeSymbol('Eur-Usd').category).toBe('Major');
    expect(universe.analyzeSymbol('GBPJPY').category).toBe('Minor');
    expect(universe.analyzeSymbol('USD_ZAR').isValidUniverse).toBe(false);
    expect(universe.analyzeSymbol('BTC_USD').isValidUniverse).toBe(false);
    expect(universe.analyzeSymbol(null).category).toBe('Invalid Input');
  });
});