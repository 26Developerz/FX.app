import { createHash, randomUUID } from 'node:crypto';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import type { RawCandle } from './market-pattern-advisor.js';

export type OpportunityEventType =
  | 'CANDIDATE_GENERATED'
  | 'NO_SIGNAL'
  | 'CHROMA_NEUTRAL'
  | 'CHROMA_VETO'
  | 'CHROMA_ABSTENTION'
  | 'RISK_VETO'
  | 'ACCOUNT_HEALTH_VETO'
  | 'PREVIEW_READY'
  | 'LIVE_OBSERVATION'
  | 'LIVE_SUBMISSION_REQUESTED'
  | 'LIVE_SUBMISSION_UNKNOWN'
  | 'LIVE_SUBMISSION_ACKNOWLEDGED'
  | 'COMPLETED'
  | 'CHROMA_UNAVAILABLE'
  | 'CHROMA_LATE';

export interface OpportunityIdentity {
  candidateId: string;
  signalId: string;
  snapshotId: string;
  strategyRunId: string;
  correlationId: string;
}

export interface PointInTimeSnapshot {
  identity: OpportunityIdentity;
  pair: string;
  side: 'BUY' | 'SELL';
  marketEventTime: Date;
  receivedAt: Date;
  decisionTime: Date;
  strategyVersion: string;
  featureVersion: string;
  normalizationVersion: string;
  configurationHash: string;
  bid: number;
  ask: number;
  spreadPips: number;
  atrPips: number;
  structureRegime: string;
  featureVector: readonly number[];
  featureHash: string;
}

const STRATEGY_VERSION = 'high-activity-advisor-1.0.0';
const FEATURE_VERSION = 'dual-timeframe-ohlc-1.0.0';
const NORMALIZATION_VERSION = 'raw-point-in-time-1.0.0';

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;
}

export function hashOpportunityPayload(value: Readonly<Record<string, unknown>>): string {
  return sha256(value);
}

function assertFiniteVector(vector: readonly number[]): void {
  if (vector.length === 0 || vector.some((value) => !Number.isFinite(value))) {
    throw new Error('Opportunity feature inputs must be non-empty finite values');
  }
}

export function createOpportunityIdentity(): OpportunityIdentity {
  return {
    candidateId: randomUUID(),
    signalId: randomUUID(),
    snapshotId: randomUUID(),
    strategyRunId: randomUUID(),
    correlationId: randomUUID(),
  };
}

export function buildPointInTimeSnapshot(input: {
  identity: OpportunityIdentity;
  pair: string;
  side: 'BUY' | 'SELL';
  marketEventTime: Date;
  receivedAt: Date;
  decisionTime: Date;
  bid: number;
  ask: number;
  spreadPips: number;
  atrPips: number;
  structureRegime: string;
  oneHourCloses: readonly number[];
  fiveMinuteCandles: readonly RawCandle[];
}): PointInTimeSnapshot {
  if (
    input.marketEventTime.getTime() > input.receivedAt.getTime() ||
    input.receivedAt.getTime() > input.decisionTime.getTime()
  ) {
    throw new Error('Opportunity timestamps must follow market, receipt, decision order');
  }
  if (!Number.isFinite(input.bid) || !Number.isFinite(input.ask) || input.bid <= 0 || input.ask < input.bid) {
    throw new Error('Opportunity bid/ask is invalid');
  }
  const featureVector = Object.freeze([
    ...input.oneHourCloses,
    ...input.fiveMinuteCandles.flatMap((candle) => [
      candle.open,
      candle.high,
      candle.low,
      candle.close,
    ]),
  ]);
  assertFiniteVector(featureVector);
  const configurationHash = sha256({
    strategyVersion: STRATEGY_VERSION,
    featureVersion: FEATURE_VERSION,
    normalizationVersion: NORMALIZATION_VERSION,
    hourlyLookback: 200,
    fiveMinuteMinimum: 15,
    chromaStopBlockThreshold: 0.66,
    adverseSlippageLimitPips: 0.5,
  });
  const featureHash = sha256({
    featureVersion: FEATURE_VERSION,
    normalizationVersion: NORMALIZATION_VERSION,
    featureVector,
  });
  return Object.freeze({
    identity: Object.freeze({ ...input.identity }),
    pair: input.pair,
    side: input.side,
    marketEventTime: new Date(input.marketEventTime),
    receivedAt: new Date(input.receivedAt),
    decisionTime: new Date(input.decisionTime),
    strategyVersion: STRATEGY_VERSION,
    featureVersion: FEATURE_VERSION,
    normalizationVersion: NORMALIZATION_VERSION,
    configurationHash,
    bid: input.bid,
    ask: input.ask,
    spreadPips: input.spreadPips,
    atrPips: input.atrPips,
    structureRegime: input.structureRegime,
    featureVector,
    featureHash,
  });
}

export class DurableOpportunityLedger {
  constructor(private readonly db: App['db']) {}

  async saveSnapshot(snapshot: PointInTimeSnapshot): Promise<void> {
    await this.db.insert(schema.opportunitySnapshots).values({
      snapshotId: snapshot.identity.snapshotId,
      candidateId: snapshot.identity.candidateId,
      signalId: snapshot.identity.signalId,
      strategyRunId: snapshot.identity.strategyRunId,
      pair: snapshot.pair,
      side: snapshot.side,
      marketEventTime: snapshot.marketEventTime,
      receivedAt: snapshot.receivedAt,
      decisionTime: snapshot.decisionTime,
      strategyVersion: snapshot.strategyVersion,
      featureVersion: snapshot.featureVersion,
      normalizationVersion: snapshot.normalizationVersion,
      configurationHash: snapshot.configurationHash,
      bid: String(snapshot.bid),
      ask: String(snapshot.ask),
      spreadPips: String(snapshot.spreadPips),
      atrPips: String(snapshot.atrPips),
      structureRegime: snapshot.structureRegime,
      featureVector: snapshot.featureVector,
      featureHash: snapshot.featureHash,
    });
  }

  async appendEvent(input: {
    eventType: OpportunityEventType;
    identity: OpportunityIdentity;
    intentId?: string;
    snapshotPersisted?: boolean;
    payload: Readonly<Record<string, unknown>>;
    occurredAt?: Date;
  }): Promise<void> {
    const occurredAt = input.occurredAt ?? new Date();
    await this.db.insert(schema.opportunityEvents).values({
      eventId: randomUUID(),
      eventType: input.eventType,
      candidateId: input.identity.candidateId,
      strategyRunId: input.identity.strategyRunId,
      signalId: input.identity.signalId,
      ...(input.snapshotPersisted ? { snapshotId: input.identity.snapshotId } : {}),
      ...(input.intentId ? { intentId: input.intentId } : {}),
      occurredAt,
      correlationId: input.identity.correlationId,
      schemaVersion: '1.0.0',
      payload: input.payload,
      payloadHash: hashOpportunityPayload(input.payload),
    });
  }

  async recordLiveObservation(input: {
    identity: OpportunityIdentity;
    intentId: string;
    liveAuthority: number;
    clientRequestId: string;
    pair: string;
    side: 'BUY' | 'SELL';
    quantity: number;
    originalQuantity: number;
    notionalUsd: number;
    observedAt: Date;
  }): Promise<void> {
    await this.appendEvent({
      eventType: 'LIVE_OBSERVATION',
      identity: input.identity,
      intentId: input.intentId,
      snapshotPersisted: true,
      occurredAt: input.observedAt,
      payload: {
        environment: 'LIVE',
        liveAuthority: input.liveAuthority,
        clientRequestId: input.clientRequestId,
        pair: input.pair,
        side: input.side,
        quantity: input.quantity,
        originalQuantity: input.originalQuantity,
        notionalUsd: input.notionalUsd,
        transmit: false,
      },
    });
  }
}