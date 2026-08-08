import { createConnection } from 'node:net';
import type { StrategyAdvisorDecision } from './high-activity-strategy-advisor.js';
import type { RawCandle } from './market-pattern-advisor.js';
import type { PolicyEnvironment, PublishedPolicy } from './adaptive-policy-engine.js';

const REDIS_TIMEOUT_MS = 1500;
const MARKET_TICK_REDIS_TIMEOUT_MS = 500;
const MARKET_TICK_TTL_SECONDS = 60;
const MAX_REDIS_MEMORY_BYTES = 1024 * 1024 * 1024;
const SEQUENCE_WINDOW_SECONDS = 60;
const PATTERN_SNAPSHOT_TTL_SECONDS = 600;
const PRE_AUTH_TTL_SECONDS = 10;
const PREVIEW_INTENT_STREAM = 'telemetry:stream:bot_actions';
const PREVIEW_INTENT_STREAM_MAX_LENGTH = 1_000;
const ADAPTIVE_POLICY_TTL_SECONDS = 24 * 60 * 60;
const localTickMemory = new Map<string, { bid: number; ask: number; timestamp: number }>();

export interface ChromaPatternSnapshot {
  pair: string;
  oneHourCloses: number[];
  fiveMinuteCandles: RawCandle[];
  observedAt: number;
}

export interface ChromaPreAuthRecord {
  pair: string;
  isAuthorized: boolean;
  calculatedBias: 'BUY' | 'SELL' | 'NONE';
  maxAllowedSpreadPips: number;
  heartbeat: number;
  sourceObservedAt: number;
  structuralDocumentId: string | null;
  decision: StrategyAdvisorDecision | null;
}

export interface PreviewIntent {
  pair: string;
  action: 'BUY' | 'SELL';
  price: number;
  spreadPips: number;
  adverseSlippagePips: number;
  timestamp: number;
}

export interface PreviewIntentMessage {
  id: string;
  intent: PreviewIntent;
}

function compactPair(pair: string): string | null {
  const compact = pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  return /^[A-Z]{6}$/.test(compact) ? compact : null;
}

function patternSnapshotKey(pair: string): string | null {
  const compact = compactPair(pair);
  return compact ? `market:current:bar_pattern:${compact}` : null;
}

function preAuthKey(pair: string): string | null {
  const compact = compactPair(pair);
  return compact ? `gate:pre_auth:${compact}` : null;
}

function adaptivePolicyKey(environment: PolicyEnvironment): string {
  return `adaptive:policy:published:${environment}`;
}

function encodeCommand(command: string[]): string {
  return `*${command.length}\r\n${command
    .map((part) => `$${Buffer.byteLength(part)}\r\n${part}\r\n`)
    .join('')}`;
}

function parseRespValue(buffer: string): unknown {
  const parseAt = (offset: number): { value: unknown; offset: number } => {
    const prefix = buffer[offset];
    const lineEnd = buffer.indexOf('\r\n', offset);
    if (lineEnd < 0) throw new Error('Incomplete Redis response');
    const line = buffer.slice(offset + 1, lineEnd);
    if (prefix === '+') return { value: line, offset: lineEnd + 2 };
    if (prefix === '-') throw new Error(`Redis error: ${line}`);
    if (prefix === ':') return { value: Number(line), offset: lineEnd + 2 };
    if (prefix === '$') {
      const length = Number(line);
      if (length === -1) return { value: null, offset: lineEnd + 2 };
      const start = lineEnd + 2;
      const end = start + length;
      if (buffer.length < end + 2) throw new Error('Incomplete Redis bulk response');
      return { value: buffer.slice(start, end), offset: end + 2 };
    }
    if (prefix === '*') {
      const length = Number(line);
      if (length === -1) return { value: null, offset: lineEnd + 2 };
      const values: unknown[] = [];
      let nextOffset = lineEnd + 2;
      for (let index = 0; index < length; index++) {
        const parsed = parseAt(nextOffset);
        values.push(parsed.value);
        nextOffset = parsed.offset;
      }
      return { value: values, offset: nextOffset };
    }
    throw new Error('Unsupported Redis response');
  };

  return parseAt(0).value;
}

export async function sendRedisCommand(
  redisUrl: string,
  command: string[],
  timeoutMs = REDIS_TIMEOUT_MS
): Promise<unknown> {
  if (command.length === 0) throw new Error('Redis command must not be empty');
  const url = new URL(redisUrl);
  if (url.protocol !== 'redis:') {
    throw new Error('Redis TCP URL must use redis://');
  }
  if (url.pathname.length > 1) {
    throw new Error('Redis database selection is not supported');
  }
  if (url.username && !url.password) {
    throw new Error('Redis ACL username requires a password');
  }
  const username = url.username ? decodeURIComponent(url.username) : '';
  const password = url.password ? decodeURIComponent(url.password) : '';
  const authCommand = password
    ? username ? ['AUTH', username, password] : ['AUTH', password]
    : null;

  return new Promise((resolve, reject) => {
    const socket = createConnection({
      host: url.hostname,
      port: Number(url.port || 6379),
    });
    let response = '';
    let authenticating = authCommand !== null;
    let settled = false;
    const finish = (error?: Error, value?: unknown) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };

    socket.setTimeout(timeoutMs, () =>
      finish(new Error('Redis TCP request timed out'))
    );
    socket.on('error', (error) => finish(error));
    socket.on('connect', () => {
      socket.write(encodeCommand(authCommand ?? command));
    });
    socket.on('data', (chunk) => {
      response += chunk.toString('utf8');
      try {
        const value = parseRespValue(response);
        if (authenticating) {
          if (value !== 'OK') throw new Error('Redis authentication failed');
          authenticating = false;
          response = '';
          socket.write(encodeCommand(command));
          return;
        }
        finish(undefined, value);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith('Incomplete')) {
          finish(error as Error);
        }
      }
    });
  });
}

export async function initRedis(): Promise<boolean> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return false;
  try {
    if ((await sendRedisCommand(redisUrl, ['PING'])) !== 'PONG') return false;
    const configuration = await sendRedisCommand(redisUrl, [
      'CONFIG', 'GET', 'maxmemory', 'maxmemory-policy',
    ]);
    return redisMemoryPolicyIsBounded(configuration);
  } catch {
    return false;
  }
}

export function redisMemoryPolicyIsBounded(configuration: unknown): boolean {
  if (!Array.isArray(configuration)) return false;
  const values = new Map<string, string>();
  for (let index = 0; index + 1 < configuration.length; index += 2) {
    values.set(String(configuration[index]), String(configuration[index + 1]));
  }
  const maxMemory = Number(values.get('maxmemory'));
  return Number.isSafeInteger(maxMemory) && maxMemory > 0 &&
    maxMemory <= MAX_REDIS_MEMORY_BYTES && values.get('maxmemory-policy') === 'noeviction';
}

export async function publishAdaptivePolicy(policy: PublishedPolicy): Promise<boolean> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return false;
  try {
    await sendRedisCommand(redisUrl, [
      'SET',
      adaptivePolicyKey(policy.environment),
      JSON.stringify(policy),
      'EX',
      String(ADAPTIVE_POLICY_TTL_SECONDS),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function getPublishedAdaptivePolicy(
  environment: PolicyEnvironment
): Promise<PublishedPolicy | null> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return null;
  try {
    const value = await sendRedisCommand(redisUrl, ['GET', adaptivePolicyKey(environment)]);
    if (typeof value !== 'string') return null;
    const parsed = JSON.parse(value) as Partial<PublishedPolicy>;
    if (
      typeof parsed.policyId !== 'string' ||
      typeof parsed.policyHash !== 'string' ||
      typeof parsed.signature !== 'string' ||
      parsed.environment !== environment ||
      typeof parsed.envelopeVersion !== 'string' ||
      typeof parsed.effectiveAt !== 'string' ||
      !Array.isArray(parsed.setupPolicies)
    ) return null;
    return parsed as PublishedPolicy;
  } catch {
    return null;
  }
}

export async function tagSignalContext(
  instrument: string,
  direction: string
): Promise<string> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return 'BURST_SEQUENCE_1';
  const key = `context:signal:${instrument}:${direction}:count`;
  try {
    const count = Number(await sendRedisCommand(redisUrl, ['INCR', key]));
    if (count === 1) {
      await sendRedisCommand(redisUrl, [
        'EXPIRE',
        key,
        String(SEQUENCE_WINDOW_SECONDS),
      ]);
    }
    return `BURST_SEQUENCE_${Number.isFinite(count) && count > 0 ? count : 1}`;
  } catch {
    return 'BURST_SEQUENCE_1';
  }
}

export async function storeLiveExecutionPreview(
  previewId: string,
  fields: Record<string, string>
): Promise<boolean> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return false;
  const key = `live_execution_preview:${previewId}`;
  const values = Object.entries(fields).flatMap(([field, value]) => [field, value]);
  if (values.length === 0) return false;
  try {
    await sendRedisCommand(redisUrl, ['HSET', key, ...values]);
    await sendRedisCommand(redisUrl, ['EXPIRE', key, '86400']);
    return true;
  } catch {
    return false;
  }
}

export async function publishChromaPatternSnapshot(
  snapshot: ChromaPatternSnapshot
): Promise<boolean> {
  const redisUrl = process.env.REDIS_URL?.trim();
  const key = patternSnapshotKey(snapshot.pair);
  if (!redisUrl || !key || !Number.isFinite(snapshot.observedAt)) return false;
  try {
    await sendRedisCommand(redisUrl, [
      'SET',
      key,
      JSON.stringify(snapshot),
      'EX',
      String(PATTERN_SNAPSHOT_TTL_SECONDS),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function getChromaPatternSnapshots(
  pairs: readonly string[]
): Promise<ChromaPatternSnapshot[]> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return [];
  const keys = pairs.map(patternSnapshotKey).filter((key): key is string => Boolean(key));
  if (keys.length === 0) return [];
  const response = await sendRedisCommand(redisUrl, ['MGET', ...keys]);
  if (!Array.isArray(response)) return [];
  return response.flatMap((value) => {
    if (typeof value !== 'string') return [];
    try {
      const snapshot = JSON.parse(value) as Partial<ChromaPatternSnapshot>;
      if (
        typeof snapshot.pair !== 'string' ||
        !Array.isArray(snapshot.oneHourCloses) ||
        !Array.isArray(snapshot.fiveMinuteCandles) ||
        !Number.isFinite(snapshot.observedAt)
      ) return [];
      return [snapshot as ChromaPatternSnapshot];
    } catch {
      return [];
    }
  });
}

export async function storeChromaPreAuthRecord(
  record: ChromaPreAuthRecord
): Promise<boolean> {
  const redisUrl = process.env.REDIS_URL?.trim();
  const key = preAuthKey(record.pair);
  if (!redisUrl || !key || !Number.isFinite(record.heartbeat)) return false;
  try {
    await sendRedisCommand(redisUrl, [
      'SET',
      key,
      JSON.stringify(record),
      'EX',
      String(PRE_AUTH_TTL_SECONDS),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function getChromaPreAuthRecords(
  pairs: readonly string[],
  timeoutMs = REDIS_TIMEOUT_MS
): Promise<ChromaPreAuthRecord[]> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return [];
  const keys = pairs.map(preAuthKey).filter((key): key is string => Boolean(key));
  if (keys.length === 0) return [];
  const response = await sendRedisCommand(redisUrl, ['MGET', ...keys], timeoutMs);
  if (!Array.isArray(response)) return [];
  return response.flatMap((value) => {
    if (typeof value !== 'string') return [];
    try {
      const record = JSON.parse(value) as Partial<ChromaPreAuthRecord>;
      if (
        typeof record.pair !== 'string' ||
        typeof record.isAuthorized !== 'boolean' ||
        !['BUY', 'SELL', 'NONE'].includes(String(record.calculatedBias)) ||
        !Number.isFinite(record.maxAllowedSpreadPips) ||
        !Number.isFinite(record.heartbeat) ||
        !Number.isFinite(record.sourceObservedAt)
      ) return [];
      return [record as ChromaPreAuthRecord];
    } catch {
      return [];
    }
  });
}

export async function publishPreviewIntent(intent: PreviewIntent): Promise<boolean> {
  const redisUrl = process.env.REDIS_URL?.trim();
  const compact = compactPair(intent.pair);
  if (
    !redisUrl || !compact ||
    ![intent.price, intent.spreadPips, intent.adverseSlippagePips, intent.timestamp]
      .every(Number.isFinite)
  ) return false;
  try {
    await sendRedisCommand(redisUrl, [
      'XADD',
      PREVIEW_INTENT_STREAM,
      'MAXLEN',
      '~',
      String(PREVIEW_INTENT_STREAM_MAX_LENGTH),
      '*',
      'type',
      'PREVIEW_INTENT',
      'pair',
      compact,
      'action',
      intent.action,
      'price',
      String(intent.price),
      'spreadPips',
      String(intent.spreadPips),
      'adverseSlippagePips',
      String(intent.adverseSlippagePips),
      'timestamp',
      String(intent.timestamp),
    ], 500);
    return true;
  } catch {
    return false;
  }
}

export async function readPreviewIntents(
  lastId = '0-0'
): Promise<PreviewIntentMessage[]> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return [];
  const response = await sendRedisCommand(redisUrl, [
    'XREAD',
    'COUNT',
    '10',
    'BLOCK',
    '1000',
    'STREAMS',
    PREVIEW_INTENT_STREAM,
    lastId,
  ], 1_500);
  if (!Array.isArray(response)) return [];
  const stream = response[0];
  if (!Array.isArray(stream) || !Array.isArray(stream[1])) return [];
  return stream[1].flatMap((message) => {
    if (!Array.isArray(message) || typeof message[0] !== 'string' || !Array.isArray(message[1])) {
      return [];
    }
    const fields = new Map<string, string>();
    for (let index = 0; index + 1 < message[1].length; index += 2) {
      fields.set(String(message[1][index]), String(message[1][index + 1]));
    }
    const pair = fields.get('pair') || '';
    const action = fields.get('action');
    const intent: PreviewIntent = {
      pair,
      action: action === 'SELL' ? 'SELL' : 'BUY',
      price: Number(fields.get('price')),
      spreadPips: Number(fields.get('spreadPips')),
      adverseSlippagePips: Number(fields.get('adverseSlippagePips')),
      timestamp: Number(fields.get('timestamp')),
    };
    if (
      !compactPair(pair) ||
      (action !== 'BUY' && action !== 'SELL') ||
      ![intent.price, intent.spreadPips, intent.adverseSlippagePips, intent.timestamp]
        .every(Number.isFinite)
    ) return [];
    return [{ id: message[0], intent }];
  });
}

export async function deletePreviewIntent(id: string): Promise<void> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl || !/^\d+-\d+$/.test(id)) return;
  await sendRedisCommand(redisUrl, ['XDEL', PREVIEW_INTENT_STREAM, id], 500);
}

export async function getPreviewIntentStreamLength(): Promise<number> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return 0;
  const length = Number(await sendRedisCommand(
    redisUrl,
    ['XLEN', PREVIEW_INTENT_STREAM],
    500
  ));
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new Error('Redis returned an invalid preview intent stream length');
  }
  return length;
}

export async function trimPreviewIntentStream(maxLength: number): Promise<number> {
  if (!Number.isSafeInteger(maxLength) || maxLength < 0) {
    throw new Error('Preview intent stream maximum length must be a non-negative integer');
  }
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return 0;
  const removed = Number(await sendRedisCommand(
    redisUrl,
    ['XTRIM', PREVIEW_INTENT_STREAM, 'MAXLEN', String(maxLength)],
    500
  ));
  if (!Number.isSafeInteger(removed) || removed < 0) {
    throw new Error('Redis returned an invalid preview intent trim count');
  }
  return removed;
}

export async function storeLiveMarketTick(
  instrument: string,
  tickType: number,
  price: number,
  observedAt = Date.now()
): Promise<boolean> {
  if ((tickType !== 1 && tickType !== 2) || !Number.isFinite(price) || price <= 0) {
    return false;
  }
  const redisUrl = process.env.REDIS_URL?.trim();
  const compact = instrument.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!/^[A-Z]{6}$/.test(compact)) return false;
  const field = tickType === 1 ? 'bid' : 'ask';
  const local = localTickMemory.get(compact) || { bid: 0, ask: 0, timestamp: observedAt };
  local[field] = price;
  local.timestamp = observedAt;
  localTickMemory.set(compact, local);
  if (!redisUrl) return false;
  try {
    await sendRedisCommand(redisUrl, [
      'HSET',
      `ticker:${compact}`,
      field,
      String(price),
      'ts',
      String(observedAt),
    ], MARKET_TICK_REDIS_TIMEOUT_MS);
    await sendRedisCommand(redisUrl, [
      'EXPIRE',
      `ticker:${compact}`,
      String(MARKET_TICK_TTL_SECONDS),
    ], MARKET_TICK_REDIS_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}

export async function getCachedMarketMidpoint(instrument: string): Promise<number | null> {
  const compact = instrument.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!/^[A-Z]{6}$/.test(compact)) return null;
  const redisUrl = process.env.REDIS_URL?.trim();
  if (redisUrl) {
    try {
      const response = await sendRedisCommand(
        redisUrl,
        ['HGETALL', `ticker:${compact}`],
        MARKET_TICK_REDIS_TIMEOUT_MS
      );
      if (Array.isArray(response)) {
        const fields = new Map<string, string>();
        for (let index = 0; index + 1 < response.length; index += 2) {
          fields.set(String(response[index]), String(response[index + 1]));
        }
        const bid = Number(fields.get('bid'));
        const ask = Number(fields.get('ask'));
        if (Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0) {
          return (bid + ask) / 2;
        }
      }
    } catch {
      // Fall through to the in-process quote cache.
    }
  }
  const local = localTickMemory.get(compact);
  return local && local.bid > 0 && local.ask > 0
    ? (local.bid + local.ask) / 2
    : null;
}