import { afterEach, describe, expect, test } from 'bun:test';
import { createServer } from 'node:net';
import {
  getMacroNewsContext,
  normalizeCalendarEvents,
  refreshEconomicCalendar,
  setMacroEventsForTesting,
} from '../src/services/calendar-context-service';
import { createNarrativeEmbedding } from '../src/services/chroma-memory-hub';
import {
  getCachedMarketMidpoint,
  redisMemoryPolicyIsBounded,
  sendRedisCommand,
  storeLiveMarketTick,
  storeLiveExecutionPreview,
  tagSignalContext,
} from '../src/services/redis-context-service';

afterEach(() => {
  delete process.env.CALENDAR_API_URL;
  delete process.env.CALENDAR_API_TOKEN;
  delete process.env.ECONOMIC_CALENDAR_URL;
  delete process.env.ECONOMIC_CALENDAR_TOKEN;
  delete process.env.REDIS_URL;
  setMacroEventsForTesting([]);
});

describe('economic calendar context', () => {
  test('normalizes high-impact events and matches either instrument currency', () => {
    const now = Date.parse('2026-07-28T12:00:00Z');
    const events = normalizeCalendarEvents([
      { country: 'USD', event: 'Nonfarm Payrolls', impact: 'HIGH', timestamp: now },
      { currency: 'EUR', title: 'ECB Rate Decision', impact: 'high', time: now / 1000 },
      { country: 'JPY', event: 'Low event', impact: 'LOW', timestamp: now },
    ]);
    expect(events).toHaveLength(2);
    setMacroEventsForTesting(events);
    expect(getMacroNewsContext('EUR_USD', now)).toBe(
      'HIGH_VOLATILITY_ANNOUNCEMENT_USD_NONFARM_PAYROLLS'
    );
    expect(getMacroNewsContext('GBP_JPY', now)).toBe(
      'STANDARD_REGIME_MARKET_CONSOLIDATION'
    );
  });

  test('normalizes importance and common economic calendar fields', () => {
    const now = Date.parse('2026-07-28T12:00:00Z');
    const events = normalizeCalendarEvents({
      economic_calendar: [
        {
          id: 'calendar-1',
          country: 'USA',
          event_name: 'Federal Reserve Decision',
          importance: '3',
          date: new Date(now).toISOString(),
          prior: '4.50%',
          forecast: '4.25%',
        },
      ],
    });
    expect(events).toEqual([
      {
        id: 'calendar-1',
        country: 'USD',
        event: 'Federal Reserve Decision',
        impact: 'HIGH',
        timestamp: now,
        prior: '4.50%',
        forecast: '4.25%',
      },
    ]);
    setMacroEventsForTesting(events);
    expect(getMacroNewsContext('EUR_USD', now)).toBe(
      'HIGH_VOLATILITY_ANNOUNCEMENT_USD_FEDERAL_RESERVE_DECISION'
    );
  });

  test('refreshes from the configured URL and preserves a fail-open baseline', async () => {
    const originalFetch = globalThis.fetch;
    const now = Date.now();
    process.env.CALENDAR_API_URL = 'https://calendar.test/events';
    globalThis.fetch = (async () =>
      Response.json({
        events: [{ country: 'GBP', event: 'GDP', impact: 'HIGH', timestamp: now }],
      })) as typeof fetch;
    try {
      await refreshEconomicCalendar();
      expect(getMacroNewsContext('GBP_USD', now)).toBe(
        'HIGH_VOLATILITY_ANNOUNCEMENT_GBP_GDP'
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('normalizes and requests the generic bearer feed contract', async () => {
    const originalFetch = globalThis.fetch;
    const now = Date.now();
    process.env.CALENDAR_API_URL = 'https://calendar.test/events';
    process.env.CALENDAR_API_TOKEN = 'verified-token';
    let request: Request | undefined;
    let requestCount = 0;
    globalThis.fetch = (async (input, init) => {
      requestCount++;
      request = new Request(input, init);
      return Response.json([
        {
          id: 'event-1',
          name: 'BoC Rate Decision',
          currency: 'CAD',
          volatility: 'HIGH',
          dateUtc: new Date(now).toISOString(),
        },
        {
          id: 'event-2',
          name: 'UK GDP',
          currency: 'GBP',
          volatility: 'HIGH',
          dateUtc: new Date(now).toISOString(),
        },
      ]);
    }) as typeof fetch;
    try {
      await refreshEconomicCalendar();
      await refreshEconomicCalendar();
      expect(requestCount).toBe(1);
      expect(request?.headers.get('Authorization')).toBe('Bearer verified-token');
      expect(new URL(request!.url).searchParams.has('rangeStart')).toBe(true);
      expect(new URL(request!.url).searchParams.has('rangeEnd')).toBe(true);
      expect(getMacroNewsContext('CAD_JPY', now)).toBe(
        'HIGH_VOLATILITY_ANNOUNCEMENT_CAD_BOC_RATE_DECISION'
      );
      expect(getMacroNewsContext('GBP_USD', now)).toBe(
        'HIGH_VOLATILITY_ANNOUNCEMENT_GBP_UK_GDP'
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('Redis sequence context', () => {
  test('authenticates with Redis ACL credentials before sending a command', async () => {
    const commands: string[] = [];
    const server = createServer((socket) => {
      socket.on('data', (data) => {
        const command = data.toString('utf8');
        commands.push(command);
        socket.write(command.includes('\r\nAUTH\r\n') ? '+OK\r\n' : '+PONG\r\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    try {
      expect(await sendRedisCommand(
        `redis://trader:encoded%20secret@127.0.0.1:${address.port}`,
        ['PING']
      )).toBe('PONG');
      expect(commands).toHaveLength(2);
      expect(commands[0]).toContain('\r\nAUTH\r\n');
      expect(commands[0]).toContain('\r\ntrader\r\n');
      expect(commands[0]).toContain('\r\nencoded secret\r\n');
      expect(commands[1]).toContain('\r\nPING\r\n');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  test('increments burst tags over raw Redis TCP commands', async () => {
    let count = 0;
    const server = createServer((socket) => {
      socket.on('data', (data) => {
        const command = data.toString('utf8');
        if (command.includes('\r\nINCR\r\n')) {
          count++;
          socket.end(`:${count}\r\n`);
        } else if (command.includes('\r\nEXPIRE\r\n')) {
          socket.end(':1\r\n');
        } else {
          socket.end('-ERR unsupported\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    process.env.REDIS_URL = `redis://127.0.0.1:${address.port}`;
    try {
      expect(await tagSignalContext('EUR_USD', 'LONG')).toBe('BURST_SEQUENCE_1');
      expect(await tagSignalContext('EUR_USD', 'LONG')).toBe('BURST_SEQUENCE_2');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  test('returns a neutral sequence when Redis is unavailable', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:1';
    expect(await tagSignalContext('EUR_USD', 'LONG')).toBe('BURST_SEQUENCE_1');
  });

  test('stores live review previews with a 24-hour expiration', async () => {
    const commands: string[] = [];
    const server = createServer((socket) => {
      socket.on('data', (data) => {
        const command = data.toString('utf8');
        commands.push(command);
        socket.end(command.includes('\r\nHSET\r\n') ? ':2\r\n' : ':1\r\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    process.env.REDIS_URL = `redis://127.0.0.1:${address.port}`;
    try {
      expect(await storeLiveExecutionPreview('preview-1', {
        pair: 'EUR/USD',
        action: 'BUY',
      })).toBe(true);
      expect(commands[0]).toContain('live_execution_preview:preview-1');
      expect(commands[0]).toContain('\r\nHSET\r\n');
      expect(commands[1]).toContain('\r\nEXPIRE\r\n');
      expect(commands[1]).toContain('\r\n86400\r\n');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  test('stores Level 1 ticks and reads an atomic midpoint hash', async () => {
    const commands: string[] = [];
    const server = createServer((socket) => {
      socket.on('data', (data) => {
        const command = data.toString('utf8');
        commands.push(command);
        if (command.includes('\r\nHGETALL\r\n')) {
          socket.end('*4\r\n$3\r\nbid\r\n$6\r\n1.0849\r\n$3\r\nask\r\n$6\r\n1.0851\r\n');
        } else {
          socket.end(':2\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    process.env.REDIS_URL = `redis://127.0.0.1:${address.port}`;
    try {
      expect(await storeLiveMarketTick('EUR/USD', 1, 1.0849, 123)).toBe(true);
      expect(commands[0]).toContain('ticker:EURUSD');
      expect(commands[0]).toContain('\r\nbid\r\n');
      expect(commands[0]).toContain('\r\nts\r\n');
      expect(commands[1]).toContain('\r\nEXPIRE\r\n');
      expect(commands[1]).toContain('\r\n60\r\n');
      expect(await getCachedMarketMidpoint('EURUSD')).toBe(1.085);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  test('requires a hard Redis ceiling with fail-closed noeviction policy', () => {
    expect(redisMemoryPolicyIsBounded([
      'maxmemory', String(1024 * 1024 * 1024),
      'maxmemory-policy', 'noeviction',
    ])).toBe(true);
    expect(redisMemoryPolicyIsBounded([
      'maxmemory', '0',
      'maxmemory-policy', 'noeviction',
    ])).toBe(false);
    expect(redisMemoryPolicyIsBounded([
      'maxmemory', String(2 * 1024 * 1024 * 1024),
      'maxmemory-policy', 'allkeys-lru',
    ])).toBe(false);
  });

  test('falls back to in-process Level 1 memory without Redis', async () => {
    delete process.env.REDIS_URL;
    expect(await storeLiveMarketTick('GBP/CHF', 1, 1.11, 100)).toBe(false);
    expect(await storeLiveMarketTick('GBP/CHF', 2, 1.12, 101)).toBe(false);
    expect(await getCachedMarketMidpoint('GBPCHF')).toBe(1.1150000000000002);
  });
});

test('macro narrative embeddings are deterministic and normalized', () => {
  const narrative = 'HIGH_VOLATILITY_ANNOUNCEMENT_GDP | Sequence: BURST_SEQUENCE_2';
  const embedding = createNarrativeEmbedding(narrative);
  expect(embedding).toHaveLength(128);
  expect(createNarrativeEmbedding(narrative)).toEqual(embedding);
  expect(Math.hypot(...embedding)).toBeCloseTo(1);
});