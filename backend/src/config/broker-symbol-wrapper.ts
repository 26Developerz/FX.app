export type BrokerSymbolFormat = 'raw' | 'flat';
export type BrokerSymbolCategory =
  | 'Major'
  | 'Minor'
  | 'Exotic/Blocked'
  | 'Invalid Input';

export interface BrokerSymbolAnalysis {
  standardizedSymbol: string | null;
  isValidUniverse: boolean;
  category: BrokerSymbolCategory;
  baseCurrency: string | null;
  quoteCurrency: string | null;
}

export const MAJOR_PAIRS = [
  'EUR/USD',
  'GBP/USD',
  'USD/JPY',
  'USD/CHF',
  'AUD/USD',
  'USD/CAD',
  'NZD/USD',
] as const;

export const MINOR_PAIRS = [
  'EUR/GBP',
  'EUR/JPY',
  'EUR/CHF',
  'EUR/CAD',
  'EUR/AUD',
  'GBP/JPY',
  'GBP/CHF',
  'GBP/AUD',
  'AUD/JPY',
  'NZD/JPY',
  'CAD/JPY',
] as const;

export type FxPair = typeof MAJOR_PAIRS[number] | typeof MINOR_PAIRS[number];
export type CompactFxPair = RemoveSlash<FxPair>;
export type FxPairFamily =
  | 'usd_major'
  | 'eur_cross'
  | 'gbp_cross'
  | 'other_jpy_cross'
  | 'eur_pair'
  | 'gbp_pair'
  | 'jpy_pair'
  | 'chf_pair'
  | 'aud_pair'
  | 'cad_pair'
  | 'nzd_pair';
type RemoveSlash<Value extends string> = Value extends `${infer Base}/${infer Quote}`
  ? `${Base}${Quote}`
  : Value;

const PAIR_FAMILIES: Readonly<Record<CompactFxPair, readonly FxPairFamily[]>> = {
  EURUSD: ['usd_major', 'eur_pair'],
  GBPUSD: ['usd_major', 'gbp_pair'],
  USDJPY: ['usd_major', 'jpy_pair'],
  USDCHF: ['usd_major', 'chf_pair'],
  AUDUSD: ['usd_major', 'aud_pair'],
  USDCAD: ['usd_major', 'cad_pair'],
  NZDUSD: ['usd_major', 'nzd_pair'],
  EURGBP: ['eur_cross', 'eur_pair', 'gbp_pair'],
  EURJPY: ['eur_cross', 'eur_pair', 'jpy_pair'],
  EURCHF: ['eur_cross', 'eur_pair', 'chf_pair'],
  EURCAD: ['eur_cross', 'eur_pair', 'cad_pair'],
  EURAUD: ['eur_cross', 'eur_pair', 'aud_pair'],
  GBPJPY: ['gbp_cross', 'gbp_pair', 'jpy_pair'],
  GBPCHF: ['gbp_cross', 'gbp_pair', 'chf_pair'],
  GBPAUD: ['gbp_cross', 'gbp_pair', 'aud_pair'],
  AUDJPY: ['other_jpy_cross', 'aud_pair', 'jpy_pair'],
  NZDJPY: ['other_jpy_cross', 'nzd_pair', 'jpy_pair'],
  CADJPY: ['other_jpy_cross', 'cad_pair', 'jpy_pair'],
};

export function normalizeFxPair(pair: string): CompactFxPair {
  const compact = pair.trim().toUpperCase().replace(/[^A-Z]/g, '') as CompactFxPair;
  if (!(compact in PAIR_FAMILIES)) throw new Error(`Unsupported FX pair: ${pair}`);
  return compact;
}

export function getPairFamilies(pair: string): readonly FxPairFamily[] {
  return PAIR_FAMILIES[normalizeFxPair(pair)];
}

export function getPairFamilyMetadata(pair: string): Record<string, boolean> {
  return Object.fromEntries(getPairFamilies(pair).map((family) => [`family_${family}`, true]));
}

export class BrokerSymbolWrapper {
  private readonly majors = new Set<string>(MAJOR_PAIRS);
  private readonly minors = new Set<string>(MINOR_PAIRS);

  private formatSymbol(symbol: string, format: BrokerSymbolFormat): string {
    if (format === 'flat') return symbol.replace('/', '');
    return symbol;
  }

  private formatSymbols(
    symbols: Iterable<string>,
    format: BrokerSymbolFormat
  ): string[] {
    return [...symbols]
      .map((symbol) => this.formatSymbol(symbol, format))
      .sort();
  }

  getMajors(format: BrokerSymbolFormat = 'raw'): string[] {
    return this.formatSymbols(this.majors, format);
  }

  getMinors(format: BrokerSymbolFormat = 'raw'): string[] {
    return this.formatSymbols(this.minors, format);
  }

  getCombinedUniverse(format: BrokerSymbolFormat = 'raw'): string[] {
    return this.formatSymbols(new Set([...this.majors, ...this.minors]), format);
  }

  analyzeSymbol(rawSymbol: unknown): BrokerSymbolAnalysis {
    if (typeof rawSymbol !== 'string' || !rawSymbol.trim()) {
      return {
        standardizedSymbol: null,
        isValidUniverse: false,
        category: 'Invalid Input',
        baseCurrency: null,
        quoteCurrency: null,
      };
    }

    const compact = rawSymbol.trim().toUpperCase().replace(/[\s/_-]/g, '');
    const standardizedSymbol =
      compact.length === 6
        ? `${compact.slice(0, 3)}/${compact.slice(3)}`
        : rawSymbol.trim().toUpperCase();
    const isMajor = this.majors.has(standardizedSymbol);
    const isMinor = this.minors.has(standardizedSymbol);
    const isValidUniverse = isMajor || isMinor;
    const [baseCurrency, quoteCurrency] = isValidUniverse
      ? standardizedSymbol.split('/')
      : [null, null];

    return {
      standardizedSymbol,
      isValidUniverse,
      category: isMajor ? 'Major' : isMinor ? 'Minor' : 'Exotic/Blocked',
      baseCurrency,
      quoteCurrency,
    };
  }
}

export const botUniverse = new BrokerSymbolWrapper();