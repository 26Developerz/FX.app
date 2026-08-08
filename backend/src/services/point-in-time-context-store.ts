import { and, desc, eq, gte, lte } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import type { CurrencyMacroState, NewsContextFeatures } from './market-state-features.js';

export interface MacroReleaseInput {
  releaseId: string;
  currency: string;
  source: string;
  sourceRevisionId: string;
  observationPeriod: string;
  firstKnownAt: Date;
  state: CurrencyMacroState;
}

export interface NewsEventInput {
  eventId: string;
  source: string;
  sourceEventId: string;
  currencies: readonly string[];
  eventTime: Date;
  firstKnownAt: Date;
  sentiment: number;
  hawkishness: number;
  inflationConcern: number;
  growthConcern: number;
  riskOffScore: number;
  noveltyScore: number;
  payload: Readonly<Record<string, unknown>>;
}

function bounded(value: number, minimum: number, maximum: number, name: string): void {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be between ${minimum} and ${maximum}`);
  }
}

function currency(value: string): string {
  const normalized = value.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) throw new Error(`Invalid currency: ${value}`);
  return normalized;
}

export class PointInTimeContextStore {
  constructor(private readonly db: App['db']) {}

  async appendMacroRelease(input: MacroReleaseInput): Promise<boolean> {
    const normalizedCurrency = currency(input.currency);
    if (new Date(input.state.firstKnownAt).getTime() !== input.firstKnownAt.getTime()) {
      throw new Error('Macro payload firstKnownAt must match durable release time');
    }
    const inserted = await this.db.insert(schema.currencyMacroReleases).values({
      releaseId: input.releaseId,
      currency: normalizedCurrency,
      source: input.source,
      sourceRevisionId: input.sourceRevisionId,
      observationPeriod: input.observationPeriod,
      firstKnownAt: input.firstKnownAt,
      payload: input.state,
    }).onConflictDoNothing().returning({ releaseId: schema.currencyMacroReleases.releaseId });
    return inserted.length === 1;
  }

  async appendNewsEvent(input: NewsEventInput): Promise<boolean> {
    bounded(input.sentiment, -1, 1, 'News sentiment');
    bounded(input.hawkishness, -1, 1, 'News hawkishness');
    bounded(input.inflationConcern, 0, 1, 'Inflation concern');
    bounded(input.growthConcern, 0, 1, 'Growth concern');
    bounded(input.riskOffScore, 0, 1, 'Risk-off score');
    bounded(input.noveltyScore, 0, 1, 'News novelty');
    const currencies = Object.freeze([...new Set(input.currencies.map(currency))]);
    if (currencies.length === 0) throw new Error('News event must affect at least one currency');
    const inserted = await this.db.insert(schema.economicNewsEvents).values({
      ...input,
      currencies,
    }).onConflictDoNothing().returning({ eventId: schema.economicNewsEvents.eventId });
    return inserted.length === 1;
  }

  async getCurrencyStatesAsOf(
    currencies: readonly string[],
    decisionTime: Date
  ): Promise<Readonly<Record<string, CurrencyMacroState>>> {
    const result: Record<string, CurrencyMacroState> = {};
    for (const code of [...new Set(currencies.map(currency))]) {
      const rows = await this.db.select().from(schema.currencyMacroReleases).where(and(
        eq(schema.currencyMacroReleases.currency, code),
        lte(schema.currencyMacroReleases.firstKnownAt, decisionTime)
      )).orderBy(desc(schema.currencyMacroReleases.firstKnownAt)).limit(1);
      if (rows[0]) result[code] = Object.freeze({ ...rows[0].payload });
    }
    return Object.freeze(result);
  }

  async getNewsContextAsOf(pair: string, decisionTime: Date): Promise<NewsContextFeatures> {
    const compact = pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
    if (!/^[A-Z]{6}$/.test(compact)) throw new Error(`Invalid FX pair: ${pair}`);
    const relevantCurrencies = new Set([compact.slice(0, 3), compact.slice(3)]);
    const rows = (await this.db.select().from(schema.economicNewsEvents).where(and(
      lte(schema.economicNewsEvents.firstKnownAt, decisionTime),
      lte(schema.economicNewsEvents.eventTime, decisionTime),
      gte(schema.economicNewsEvents.eventTime, new Date(decisionTime.getTime() - 24 * 60 * 60_000))
    )).orderBy(desc(schema.economicNewsEvents.eventTime)).limit(500))
      .filter((row) => row.currencies.some((code) => relevantCurrencies.has(code)));
    if (rows.length === 0) return Object.freeze({
      available: false,
      sentimentDifferential: 0,
      hawkishnessDifferential: 0,
      inflationConcern: 0,
      growthConcern: 0,
      riskOffScore: 0,
      noveltyScore: 0,
      newsVelocity: 0,
      minutesSinceMaterialNews: null,
      eventIds: Object.freeze([]),
      asOf: null,
    });
    const signed = (row: typeof rows[number], value: number) => {
      const base = row.currencies.includes(compact.slice(0, 3)) ? value : 0;
      const quote = row.currencies.includes(compact.slice(3)) ? value : 0;
      return base - quote;
    };
    const average = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    return Object.freeze({
      available: true,
      sentimentDifferential: average(rows.map((row) => signed(row, row.sentiment))),
      hawkishnessDifferential: average(rows.map((row) => signed(row, row.hawkishness))),
      inflationConcern: average(rows.map((row) => row.inflationConcern)),
      growthConcern: average(rows.map((row) => row.growthConcern)),
      riskOffScore: average(rows.map((row) => row.riskOffScore)),
      noveltyScore: average(rows.map((row) => row.noveltyScore)),
      newsVelocity: rows.length / 24,
      minutesSinceMaterialNews: Math.max(0, (decisionTime.getTime() - rows[0].eventTime.getTime()) / 60_000),
      eventIds: Object.freeze(rows.map((row) => row.eventId)),
      asOf: rows[0].firstKnownAt.toISOString(),
    });
  }
}