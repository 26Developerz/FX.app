export const CRYPTO_INSTRUMENTS = [
  'BTC_USD',
  'PAXG_USD',
  'LTC_USD',
  'ETH_USD',
  'BCH_USD',
] as const;

export const CORE_INSTRUMENTS = [
  'XAU_USD',
  'XAG_USD',
  'BCO_USD',
  ...CRYPTO_INSTRUMENTS,
] as const;

export const TARGET_SYMBOLS = [
  'EUR_USD',
  'GBP_USD',
  'AUD_USD',
  'USD_CAD',
  'USD_CHF',
  'EUR_GBP',
  'EUR_JPY',
  'GBP_JPY',
  'EUR_AUD',
  'GBP_AUD',
  'AUD_JPY',
  'CAD_JPY',
  'EUR_CAD',
  'NZD_USD',
  'SGD_USD',
  'XAU_USD',
  'XAG_USD',
  'BCO_USD',
  'BTC_USD',
  'PAXG_USD',
  'LTC_USD',
  'ETH_USD',
  'BCH_USD',
] as const;

export const DEFAULT_INSTRUMENTS = TARGET_SYMBOLS;

export function isTargetInstrument(instrument: string): boolean {
  return TARGET_SYMBOLS.includes(
    instrument as (typeof TARGET_SYMBOLS)[number]
  );
}

export function isCryptoInstrument(instrument: string): boolean {
  return CRYPTO_INSTRUMENTS.includes(
    instrument as (typeof CRYPTO_INSTRUMENTS)[number]
  );
}

export function isCoreInstrument(instrument: string): boolean {
  return CORE_INSTRUMENTS.includes(
    instrument as (typeof CORE_INSTRUMENTS)[number]
  );
}