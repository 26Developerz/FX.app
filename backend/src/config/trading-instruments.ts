import { botUniverse } from './broker-symbol-wrapper.js';

export const TARGET_SYMBOLS = botUniverse.getCombinedUniverse('flat');

export const DEFAULT_INSTRUMENTS = TARGET_SYMBOLS;

export function isTargetInstrument(instrument: string): boolean {
  return botUniverse.analyzeSymbol(instrument).isValidUniverse;
}

export function isCryptoInstrument(_instrument: string): boolean {
  return false;
}

export function isCoreInstrument(_instrument: string): boolean {
  return false;
}