import { afterEach, describe, expect, test } from 'bun:test';
import { createServer, type Server } from 'node:net';
import type { StrategyAdvisorDecision } from '../src/services/high-activity-strategy-advisor';
import { PreAuthCacheManager } from '../src/services/pre-auth-cache-manager';
import type {
  ChromaPatternSnapshot,
  ChromaPreAuthRecord,
} from '../src/services/redis-context-service';
import { ChromaMentorWorker } from '../src/workers/chroma-mentor-worker';
import { ChromaPreCalcWorker } from '../src/workers/chroma-pre-calc-worker';

let server: Server | null = null;
const originalFetch = globalThis.fetch;

afterEach(async () => {
  globalThis.fetch = originalFetch;
  delete process.env.REDIS_URL;
  delete process.env.CHROMA_URL;
  if (server) {
    await new Promise<void>((resolve, reject) =>
      server!.close((error) => error ? reject(error) : resolve())
    );
    server = null;
  }
});

const approvedDecision: StrategyAdvisorDecision = {
  status: 'APPROVED',
  pair: 'EUR/USD',
  direction: 'LONG_ONLY',
  regime: 'REGIME:BULLISH_CONTINUATION_STRONG',
  signature: 'shape',
  patternDocumentId: 'pattern-1',
  matchesCount: 1,
  trainedSampleSize: 1,
  historicalStopOutRate: 0,
  historicalWinRate: 1,
  historicalAveragePips: 10,
};

function makeRecord(overrides: Partial<ChromaPreAuthRecord> = {}): ChromaPreAuthRecord {
  return {
    pair: 'EUR/USD',
    isAuthorized: true,
    calculatedBias: 'BUY',
    maxAllowedSpreadPips: 2,
    heartbeat: 10_000,
    sourceObservedAt: 9_000,
    structuralDocumentId: 'structure-1',
    decision: approvedDecision,
    ...overrides,
  };
}

function encodeArray(values: Array<string | null>): string {
  return `*${values.length}\r\n${values.map((value) =>
    value === null ? '$-1\r\n' : `$${Buffer.byteLength(value)}\r\n${value}\r\n`
  ).join('')}`;
}

function commandParts(buffer: Buffer): string[] {
  const lines = buffer.toString('utf8').split('\r\n');
  const parts: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].startsWith('$')) parts.push(lines[index + 1]);
  }
  return parts;
}

function encodePreviewIntentMessage(): string {
  const fields = [
    'type', 'PREVIEW_INTENT',
    'pair', 'EURUSD',
    'action', 'BUY',
    'price', '1.1',
    'spreadPips', '0.4',
    'adverseSlippagePips', '0.1',
    'timestamp', '1000',
  ];
  const bulk = (value: string) => `$${Buffer.byteLength(value)}\r\n${value}\r\n`;
  return `*1\r\n*2\r\n${bulk('telemetry:stream:bot_actions')}*1\r\n*2\r\n${
    bulk('1-0')
  }*${fields.length}\r\n${fields.map(bulk).join('')}`;
}

describe('Chroma pre-authorization cache', () => {
  test('fails closed for missing, stale, vetoed, conflicting, and wide-spread state', () => {
    const cache = new PreAuthCacheManager();
    expect(cache.getSecurityClearance('EURUSD', 'BUY', 1, 10_000)).toEqual({
      safe: false,
      reason: 'SYMBOL_NOT_PROVISIONED_IN_CACHE',
    });

    cache.setForTesting(makeRecord({ heartbeat: 7_999 }));
    expect(cache.getSecurityClearance('EURUSD', 'BUY', 1, 10_000).safe).toBe(false);

    cache.setForTesting(makeRecord({ isAuthorized: false }));
    expect(cache.getSecurityClearance('EURUSD', 'BUY', 1, 10_000).safe).toBe(false);

    cache.setForTesting(makeRecord());
    expect(cache.getSecurityClearance('EURUSD', 'SELL', 1, 10_000).safe).toBe(false);
    expect(cache.getSecurityClearance('EURUSD', 'BUY', 2.1, 10_000).safe).toBe(false);
    expect(cache.getSecurityClearance('EURUSD', 'BUY', 1, 10_000).safe).toBe(true);
    expect(cache.metricTotalPreviewsProcessed).toBe(6);
    expect(cache.metricLastEvaluationTimeNs).toBeGreaterThanOrEqual(0);
    expect(cache.metricMaxEvaluationTimeNs).toBeGreaterThanOrEqual(
      cache.metricLastEvaluationTimeNs
    );
  });

  test('pre-calculates an authorized FX decision and stores it in Redis', async () => {
    const candles = Array.from({ length: 21 }, (_, index) => {
      const open = 1 + index * 0.001;
      return { open, high: open + 0.0012, low: open - 0.0002, close: open + 0.001 };
    });
    const snapshot: ChromaPatternSnapshot = {
      pair: 'EUR/USD',
      oneHourCloses: [...Array(199).fill(1), 2],
      fiveMinuteCandles: candles,
      observedAt: 123,
    };
    let storedRecord: ChromaPreAuthRecord | null = null;

    server = createServer((socket) => {
      socket.on('data', (buffer) => {
        const parts = commandParts(buffer);
        if (parts[0] === 'MGET') {
          socket.end(encodeArray([JSON.stringify(snapshot), ...Array(17).fill(null)]));
          return;
        }
        if (parts[0] === 'SET' && parts[1] === 'gate:pre_auth:EURUSD') {
          storedRecord = JSON.parse(parts[2]) as ChromaPreAuthRecord;
          socket.end('+OK\r\n');
          return;
        }
        socket.end('-ERR unsupported\r\n');
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Redis test port');
    process.env.REDIS_URL = `redis://127.0.0.1:${address.port}`;
    process.env.CHROMA_URL = 'http://chroma.test';
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) as { name?: string } : {};
      if (url.endsWith('/collections')) return Response.json({ id: `${body.name}-id` });
      if (url.endsWith('/query')) return Response.json({ ids: [[]], metadatas: [[]] });
      return new Response(null, { status: 201 });
    }) as typeof fetch;

    expect(await new ChromaPreCalcWorker().runOnce(1_000)).toBe(1);
    expect(storedRecord).toMatchObject({
      pair: 'EUR/USD',
      isAuthorized: true,
      calculatedBias: 'BUY',
      heartbeat: 1_000,
      sourceObservedAt: 123,
    });
    expect(storedRecord?.decision?.status).toBe('APPROVED_WITHOUT_HISTORY');
  });

  test('persists preview intent to Chroma before acknowledging the stream message', async () => {
    let deletedId: string | null = null;
    const requests: Array<{ input: string; body: Record<string, unknown> }> = [];
    server = createServer((socket) => {
      socket.on('data', (buffer) => {
        const parts = commandParts(buffer);
        if (parts[0] === 'XREAD') {
          socket.end(encodePreviewIntentMessage());
          return;
        }
        if (parts[0] === 'XDEL') {
          deletedId = parts[2];
          socket.end(':1\r\n');
          return;
        }
        socket.end('-ERR unsupported\r\n');
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Redis test port');
    process.env.REDIS_URL = `redis://127.0.0.1:${address.port}`;
    process.env.CHROMA_URL = 'http://chroma.test';
    globalThis.fetch = (async (input, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      requests.push({ input: String(input), body });
      return requests.length === 1
        ? Response.json({ id: 'execution-id' })
        : new Response(null, { status: 201 });
    }) as typeof fetch;

    expect(await new ChromaMentorWorker().runOnce()).toBe(1);
    expect(requests[1].body).toMatchObject({
      ids: ['preview-intent-1-0'],
      embeddings: [[0.4, 0.1]],
    });
    expect(deletedId).toBe('1-0');
  });
});
