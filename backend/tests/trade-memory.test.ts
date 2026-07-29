import { describe, expect, test } from 'bun:test';
import {
  TradeMemory,
  assessHistoricalOutcomes,
  calculateMarketBehavior,
  calculateProfitPips,
  confidenceSizeMultiplier,
  createTextEmbedding,
} from '../src/services/trade-memory';

describe('trade memory historical gate', () => {
  test('allows a setup when there is no valid history', () => {
    expect(assessHistoricalOutcomes([])).toEqual({
      allowed: true,
      sampleSize: 0,
      wins: 0,
      losses: 0,
      winRate: null,
      sizeMultiplier: 1,
    });
    expect(assessHistoricalOutcomes([null, 'PENDING', undefined])).toEqual({
      allowed: true,
      sampleSize: 0,
      wins: 0,
      losses: 0,
      winRate: null,
      sizeMultiplier: 1,
    });
  });

  test('blocks similar setups below the configured win-rate threshold', () => {
    expect(
      assessHistoricalOutcomes(['WIN', 'LOSS', 'LOSS', 'WIN', 'LOSS'])
    ).toEqual({
      allowed: false,
      sampleSize: 5,
      wins: 2,
      losses: 3,
      winRate: 0.4,
      sizeMultiplier: 0.5,
    });
  });

  test('allows similar setups at or above the configured threshold', () => {
    expect(assessHistoricalOutcomes(['WIN', 'LOSS', 'WIN', 'WIN', 'LOSS'])).toEqual({
      allowed: true,
      sampleSize: 5,
      wins: 3,
      losses: 2,
      winRate: 0.6,
      sizeMultiplier: 1,
    });
  });

  test('scales confidence only within the bounded risk bands', () => {
    expect(confidenceSizeMultiplier(null)).toBe(1);
    expect(confidenceSizeMultiplier(0.59)).toBe(0.5);
    expect(confidenceSizeMultiplier(0.6)).toBe(1);
    expect(confidenceSizeMultiplier(0.75)).toBe(1.5);
  });

  test('queries ten neighbors constrained by all signal dimensions', async () => {
    const originalFetch = globalThis.fetch;
    const originalChromaUrl = process.env.CHROMA_URL;
    const requestBodies: unknown[] = [];
    process.env.CHROMA_URL = 'http://chroma.test';
    globalThis.fetch = (async (_input, init) => {
      requestBodies.push(JSON.parse(String(init?.body)));
      if (requestBodies.length === 1) {
        return Response.json({ id: 'collection-1' });
      }
      return Response.json({ metadatas: [[]] });
    }) as typeof fetch;

    try {
      const memory = new TradeMemory();
      await memory.assess({
        instrument: 'EUR_USD',
        side: 'LONG',
        strategy: 'PULLBACK',
        session: 'LONDON_SESSION',
        marketContext: 'EMA pullback',
        macroTrend: 'BULLISH_TREND',
        averageVolatility: 0.001,
        triggerPrice: 1.1,
      });

      const queryBody = requestBodies[1] as Record<string, unknown>;
      expect(queryBody).toMatchObject({
        n_results: 10,
        where: {
          $and: [
            { instrument: { $eq: 'EUR_USD' } },
            { side: { $eq: 'LONG' } },
            { strategy: { $eq: 'PULLBACK' } },
            { session: { $eq: 'LONDON_SESSION' } },
            { macroTrend: { $eq: 'BULLISH_TREND' } },
          ],
        },
      });
      expect(queryBody.query_texts).toBeUndefined();
      expect(queryBody.query_embeddings).toEqual([
        createTextEmbedding(
          'Instrument: EUR_USD Side: LONG Strategy: PULLBACK Session: LONDON_SESSION MacroTrend: BULLISH_TREND Context: EMA pullback'
        ),
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalChromaUrl === undefined) delete process.env.CHROMA_URL;
      else process.env.CHROMA_URL = originalChromaUrl;
    }
  });

  test('creates deterministic normalized local embeddings', () => {
    const embedding = createTextEmbedding('EUR_USD bullish pullback');
    expect(embedding).toHaveLength(128);
    expect(createTextEmbedding('EUR_USD bullish pullback')).toEqual(embedding);
    expect(Math.hypot(...embedding)).toBeCloseTo(1);
    expect(() => createTextEmbedding('invalid', 0)).toThrow();
  });

  test('simulates Redis locks and freezes outside production', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalRedisUrl = process.env.REDIS_REST_URL;
    const originalLocalFallback = process.env.TRADING_MEMORY_LOCAL_FALLBACK;
    process.env.NODE_ENV = 'test';
    delete process.env.REDIS_REST_URL;
    process.env.TRADING_MEMORY_LOCAL_FALLBACK = 'true';

    try {
      const memory = new TradeMemory();
      const context = {
        instrument: 'LOCAL_TEST_PAIR',
        side: 'LONG' as const,
        strategy: 'LOCAL_TEST',
        session: 'LOCAL',
        marketContext: 'in-memory fallback',
        macroTrend: 'RANGING' as const,
        averageVolatility: 0.01,
        triggerPrice: 1,
      };

      expect(await memory.acquireSignalLock(context)).toBe(true);
      expect(await memory.acquireSignalLock(context)).toBe(false);
      expect(await memory.isInstrumentFrozen(context.instrument)).toBe(false);
      await memory.freezeInstrument(context.instrument, 3);
      expect(await memory.isInstrumentFrozen(context.instrument)).toBe(true);
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
      if (originalRedisUrl === undefined) delete process.env.REDIS_REST_URL;
      else process.env.REDIS_REST_URL = originalRedisUrl;
      if (originalLocalFallback === undefined) {
        delete process.env.TRADING_MEMORY_LOCAL_FALLBACK;
      } else {
        process.env.TRADING_MEMORY_LOCAL_FALLBACK = originalLocalFallback;
      }
    }
  });
});

describe('market behavior memory', () => {
  test('classifies bullish, bearish, and ranging histories chronologically', () => {
    expect(calculateMarketBehavior([1, 1.006])).toEqual({
      macroTrend: 'BULLISH_TREND',
      averageVolatility: 0.006000000000000005,
    });
    expect(calculateMarketBehavior([1.006, 1])).toEqual({
      macroTrend: 'BEARISH_TREND',
      averageVolatility: 0.006000000000000005,
    });
    expect(calculateMarketBehavior([1, 1.002, 1.001])).toEqual({
      macroTrend: 'RANGING',
      averageVolatility: 0.0020000000000000018,
    });
  });

  test('calculates signed pip performance for LONG and SHORT outcomes', () => {
    expect(calculateProfitPips('LONG', 1.1, 1.102, -4)).toBeCloseTo(20);
    expect(calculateProfitPips('SHORT', 150, 149.8, -2)).toBeCloseTo(20);
    expect(calculateProfitPips('LONG', 1.1, 1.099, -4)).toBeCloseTo(-10);
    expect(() => calculateProfitPips('LONG', 1.1, 1.2, -1.5)).toThrow();
  });
});