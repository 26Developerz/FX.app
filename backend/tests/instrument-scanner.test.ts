import { describe, expect, test } from 'bun:test';
import {
  classifyInstrumentAsset,
  selectSupportedAccountInstruments,
} from '../src/services/instrument-scanner';

describe('classifyInstrumentAsset', () => {
  test('uses OANDA tags to identify cryptocurrency instruments', () => {
    expect(
      classifyInstrumentAsset({
        type: 'CFD',
        tags: [{ type: 'ASSET_CLASS', name: 'Cryptocurrency' }],
      })
    ).toBe('cryptocurrency');
  });

  test('uses Forex rules only for OANDA currency instruments', () => {
    expect(classifyInstrumentAsset({ type: 'CURRENCY' })).toBe('forex');
    expect(
      classifyInstrumentAsset({
        type: 'CFD',
        tags: [{ type: 'ASSET_CLASS', name: 'Index' }],
      })
    ).toBe('unsupported');
    expect(classifyInstrumentAsset({ type: 'METAL' })).toBe('unsupported');
  });
});

describe('selectSupportedAccountInstruments', () => {
  test('keeps the complete 68-instrument broker universe', () => {
    const availableInstruments = Array.from({ length: 68 }, (_, index) => ({
      name: `BROKER_INSTRUMENT_${index + 1}`,
    }));

    expect(selectSupportedAccountInstruments(availableInstruments)).toEqual(
      availableInstruments.map((instrument) => instrument.name)
    );
  });

  test('includes every instrument exposed by the connected account', () => {
    const selected = selectSupportedAccountInstruments([
      { name: 'EUR_USD' },
      { name: 'XAU_USD' },
      { name: 'BCO_USD' },
      { name: 'BTC_USD' },
      { name: 'USB10Y_USD' },
    ]);

    expect(selected).toEqual([
      'EUR_USD',
      'XAU_USD',
      'BCO_USD',
      'BTC_USD',
      'USB10Y_USD',
    ]);
  });

  test('removes blank and duplicate broker symbols', () => {
    expect(
      selectSupportedAccountInstruments([
        { name: 'EUR_USD' },
        { name: 'EUR_USD' },
        { name: '  ' },
        {},
      ])
    ).toEqual(['EUR_USD']);
  });
});