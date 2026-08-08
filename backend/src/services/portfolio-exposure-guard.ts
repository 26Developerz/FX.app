import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import type { OrderIntent } from './unified-execution-pipeline.js';

export interface FxExposurePosition {
  pair: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  price: number;
}

const EXPOSURE_BEARING_INTENT_STATES = [
  'RESERVED',
  'SUBMITTING',
  'UNKNOWN',
  'RECONCILING',
  'BROKER_ACKNOWLEDGED',
  'ACKNOWLEDGED',
  'WORKING',
  'PARTIALLY_FILLED',
  'FILLED',
  'EXIT_PROTECTION_CONFIRMED',
] as const;

function compactPair(pair: string): string {
  const compact = pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!/^[A-Z]{6}$/.test(compact)) throw new Error(`Invalid FX exposure pair: ${pair}`);
  return compact;
}

function addCurrencyLegs(target: Map<string, number>, position: FxExposurePosition): void {
  if (!Number.isFinite(position.quantity) || position.quantity <= 0) {
    throw new Error('FX exposure quantity must be finite and positive');
  }
  if (!Number.isFinite(position.price) || position.price <= 0) {
    throw new Error('FX exposure price must be finite and positive');
  }
  const pair = compactPair(position.pair);
  const base = pair.slice(0, 3);
  const quote = pair.slice(3);
  const direction = position.side === 'BUY' ? 1 : -1;
  target.set(base, (target.get(base) ?? 0) + direction * position.quantity);
  target.set(quote, (target.get(quote) ?? 0) - direction * position.quantity * position.price);
}

export function deriveUsdConversionRates(
  pairMidpoints: Readonly<Record<string, number>>
): ReadonlyMap<string, number> {
  const graph = new Map<string, Array<{ currency: string; rate: number }>>();
  for (const [rawPair, midpoint] of Object.entries(pairMidpoints)) {
    if (!Number.isFinite(midpoint) || midpoint <= 0) continue;
    const pair = compactPair(rawPair);
    const base = pair.slice(0, 3);
    const quote = pair.slice(3);
    graph.set(base, [...(graph.get(base) ?? []), { currency: quote, rate: midpoint }]);
    graph.set(quote, [...(graph.get(quote) ?? []), { currency: base, rate: 1 / midpoint }]);
  }
  const rates = new Map<string, number>([['USD', 1]]);
  const queue = ['USD'];
  while (queue.length > 0) {
    const currency = queue.shift()!;
    const currencyUsd = rates.get(currency)!;
    for (const edge of graph.get(currency) ?? []) {
      if (rates.has(edge.currency)) continue;
      rates.set(edge.currency, currencyUsd / edge.rate);
      queue.push(edge.currency);
    }
  }
  return rates;
}

export function calculatePortfolioExposureMultiplier(input: {
  current: readonly FxExposurePosition[];
  proposed: FxExposurePosition;
  equityUsd: number;
  maximumCurrencyExposureFraction: number;
  usdRates: ReadonlyMap<string, number>;
}): number {
  if (!Number.isFinite(input.equityUsd) || input.equityUsd <= 0) {
    throw new Error('Portfolio equity must be finite and positive');
  }
  if (
    !Number.isFinite(input.maximumCurrencyExposureFraction) ||
    input.maximumCurrencyExposureFraction <= 0 ||
    input.maximumCurrencyExposureFraction > 1
  ) {
    throw new Error('Maximum currency exposure fraction must be in (0, 1]');
  }
  const currentLegs = new Map<string, number>();
  for (const position of input.current) addCurrencyLegs(currentLegs, position);
  const proposedLegs = new Map<string, number>();
  addCurrencyLegs(proposedLegs, input.proposed);
  const maximumUsd = input.equityUsd * input.maximumCurrencyExposureFraction;
  let multiplier = 1;
  for (const [currency, proposedUnits] of proposedLegs) {
    const usdRate = input.usdRates.get(currency);
    if (!usdRate || !Number.isFinite(usdRate) || usdRate <= 0) return 0;
    const currentUsd = (currentLegs.get(currency) ?? 0) * usdRate;
    const proposedUsd = proposedUnits * usdRate;
    if (currentUsd !== 0 && Math.sign(currentUsd) !== Math.sign(proposedUsd)) continue;
    const availableUsd = Math.max(0, maximumUsd - Math.abs(currentUsd));
    multiplier = Math.min(multiplier, availableUsd / Math.abs(proposedUsd));
  }
  return Math.max(0, Math.min(1, multiplier));
}

function intentPosition(intent: OrderIntent, quantity = intent.quantity): FxExposurePosition {
  return {
    pair: intent.pair,
    side: intent.side,
    quantity,
    price: intent.requestedPrice,
  };
}

export class DurablePortfolioExposureReader {
  constructor(private readonly db: App['db']) {}

  async load(accountId: string): Promise<readonly FxExposurePosition[]> {
    const lots = await this.db.select({
      intentId: schema.positionLots.intentId,
      quantity: schema.positionLots.quantity,
      intent: schema.intentReservations.intentPayload,
    }).from(schema.positionLots).innerJoin(schema.intentReservations, and(
      eq(schema.intentReservations.accountId, schema.positionLots.accountId),
      eq(schema.intentReservations.intentId, schema.positionLots.intentId),
      eq(schema.intentReservations.mode, 'LIVE')
    )).where(and(
      eq(schema.positionLots.accountId, accountId),
      isNull(schema.positionLots.closedAt)
    ));
    const positionedIntentIds = new Set(lots.map((lot) => lot.intentId));
    const intents = await this.db.select({
      intentId: schema.intentReservations.intentId,
      intent: schema.intentReservations.intentPayload,
    }).from(schema.intentReservations).where(and(
      eq(schema.intentReservations.accountId, accountId),
      eq(schema.intentReservations.mode, 'LIVE'),
      inArray(schema.intentReservations.state, [...EXPOSURE_BEARING_INTENT_STATES])
    ));
    const exposures: FxExposurePosition[] = [];
    for (const lot of lots) {
      if (!lot.intent) throw new Error('Open position has no immutable intent economics');
      exposures.push(intentPosition(lot.intent, lot.quantity));
    }
    for (const row of intents) {
      if (positionedIntentIds.has(row.intentId)) continue;
      if (!row.intent) throw new Error('Active intent has no immutable economic payload');
      exposures.push(intentPosition(row.intent));
    }
    return Object.freeze(exposures);
  }
}