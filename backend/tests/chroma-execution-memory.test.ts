import { describe, expect, test } from 'bun:test';
import {
  ChromaMemoryHub,
  createStructuralShapeSignature,
} from '../src/services/chroma-memory-hub';
import { getPairFamilyMetadata } from '../src/config/broker-symbol-wrapper';

describe('Chroma execution memory', () => {
  test('archives passive broker execution metrics without strategy metadata', async () => {
    const originalFetch = globalThis.fetch;
    const originalChromaUrl = process.env.CHROMA_URL;
    const requests: Array<{ input: string; body: Record<string, unknown> }> = [];
    process.env.CHROMA_URL = 'http://chroma.test';
    globalThis.fetch = (async (input, init) => {
      requests.push({
        input: String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return requests.length === 1
        ? Response.json({ id: 'execution-id' })
        : new Response(null, { status: 201 });
    }) as typeof fetch;

    try {
      await new ChromaMemoryHub().commitExecutionMetrics(
        'execution-1',
        'EURUSD',
        2.4,
        0.5
      );
      expect(requests[0].body).toMatchObject({
        name: 'ibkr_execution_analytics',
        metadata: { 'hnsw:space': 'l2' },
      });
      expect(requests[1].body).toMatchObject({
        ids: ['execution-1'],
        embeddings: [[2.4, 0.5]],
        metadatas: [{
          instrument: 'EURUSD',
          spread: 2.4,
          slippagePips: 0.5,
        }],
      });
      expect(JSON.stringify(requests[1].body)).not.toContain('strategy');
    } finally {
      globalThis.fetch = originalFetch;
      if (originalChromaUrl === undefined) delete process.env.CHROMA_URL;
      else process.env.CHROMA_URL = originalChromaUrl;
    }
  });

  test('queries pair-scoped patterns and preserves metadata when training outcomes', async () => {
    const originalFetch = globalThis.fetch;
    const originalChromaUrl = process.env.CHROMA_URL;
    const requests: Array<{ input: string; body: Record<string, unknown> }> = [];
    process.env.CHROMA_URL = 'http://chroma.test';
    globalThis.fetch = (async (input, init) => {
      const request = {
        input: String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      };
      requests.push(request);
      if (requests.length === 1) return Response.json({ id: 'patterns-id' });
      if (request.input.endsWith('/query')) {
        return Response.json({
          ids: [['pattern-1']],
          metadatas: [[{ pair: 'EUR/USD', regime: 'REGIME:BULLISH_CONTINUATION_STRONG' }]],
        });
      }
      if (request.input.endsWith('/get')) {
        return Response.json({
          ids: ['pattern-1'],
          metadatas: [{ pair: 'EUR/USD', signature: 'ha0:1', isTrained: false }],
        });
      }
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    try {
      const memory = new ChromaMemoryHub();
      expect(await memory.queryPatternMatches(
        'eur/usd',
        'ha0:1',
        'REGIME:BULLISH_CONTINUATION_STRONG',
        3
      )).toEqual([{
        id: 'pattern-1',
        metadata: {
          pair: 'EUR/USD',
          regime: 'REGIME:BULLISH_CONTINUATION_STRONG',
        },
      }]);
      expect(requests[1].body).toMatchObject({
        n_results: 3,
        where: { pair: 'EUR/USD' },
        include: ['metadatas', 'distances'],
      });

      expect(await memory.updatePatternOutcome('pattern-1', {
        exitReason: 'TAKE_PROFIT',
        netProfitUsd: 125,
        grossPips: 20,
      })).toBe(true);
      expect(requests[3].body).toMatchObject({
        ids: ['pattern-1'],
        metadatas: [expect.objectContaining({
          pair: 'EUR/USD',
          signature: 'ha0:1',
          exitReason: 'TAKE_PROFIT',
          netProfitUsd: 125,
          grossPips: 20,
          isTrained: true,
        })],
      });
    } finally {
      globalThis.fetch = originalFetch;
      if (originalChromaUrl === undefined) delete process.env.CHROMA_URL;
      else process.env.CHROMA_URL = originalChromaUrl;
    }
  });

  test('stores shape-normalized structural observations in a cosine collection', async () => {
    const originalFetch = globalThis.fetch;
    const originalChromaUrl = process.env.CHROMA_URL;
    const requests: Array<{ input: string; body: Record<string, unknown> }> = [];
    process.env.CHROMA_URL = 'http://chroma.test';
    globalThis.fetch = (async (input, init) => {
      requests.push({
        input: String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return requests.length === 1
        ? Response.json({ id: 'structures-id' })
        : new Response(null, { status: 201 });
    }) as typeof fetch;

    try {
      expect(await new ChromaMemoryHub().commitStructuralObservation({
        id: 'struct-EURUSD-1',
        pair: 'EUR/USD',
        regime: 'STRUCTURE:BREAKOUT_PULLBACK_VALIDATED',
        actionBias: 'ACCELERATE_TREND_ENTRY',
        sizeScale: 1.5,
        takeProfitScale: 1.8,
        stopScale: 1,
        recentCloses: [1.08, 1.081, 1.082, 1.0815, 1.083],
        observedAt: 123,
      })).toBe(true);
      expect(requests[0].body).toMatchObject({
        name: 'ibkr_structural_memory',
        metadata: { 'hnsw:space': 'cosine' },
      });
      expect(requests[1].body).toMatchObject({
        ids: ['struct-EURUSD-1'],
        metadatas: [expect.objectContaining({
          pair: 'EUR/USD',
          structuralRegime: 'STRUCTURE:BREAKOUT_PULLBACK_VALIDATED',
          actionBias: 'ACCELERATE_TREND_ENTRY',
          sizeScale: 1.5,
          lastClose: 1.083,
          isTrained: false,
          observedAt: 123,
        })],
      });
      expect(requests[1].body).toHaveProperty('embeddings');
      expect(String(requests[1].body.documents)).toContain('z-score signature');
    } finally {
      globalThis.fetch = originalFetch;
      if (originalChromaUrl === undefined) delete process.env.CHROMA_URL;
      else process.env.CHROMA_URL = originalChromaUrl;
    }
  });

  test('queries adaptive evidence with contextual and point-in-time filters', async () => {
    const originalFetch = globalThis.fetch;
    const originalChromaUrl = process.env.CHROMA_URL;
    const requests: Array<{ input: string; body: Record<string, unknown> }> = [];
    process.env.CHROMA_URL = 'http://chroma.test';
    globalThis.fetch = (async (input, init) => {
      requests.push({
        input: String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return requests.length === 1
        ? Response.json({ id: 'episodic-id' })
        : Response.json({ ids: [[]], metadatas: [[]], distances: [[]] });
    }) as typeof fetch;

    try {
      await new ChromaMemoryHub().queryAdaptiveOpportunityEvidence({
        embedding: [0.5, -0.5],
        setupType: 'TREND_PULLBACK',
        side: 'BUY',
        trendScoreBand: 'TRANSITION',
        hourlyTrendDirection: 'BULLISH',
        volatilityRegime: 'NORMAL',
        structureRegime: 'STRUCTURE:NORMAL_REGIME',
        session: 'LONDON',
        featureVersion: 'scanner-features-1.1.0',
        strategyVersion: 'multi-opportunity-scanner-1.1.0',
        decisionTimeMs: 1_786_012_800_000,
        pair: 'EUR/USD',
      });
      expect(requests[1].body).toMatchObject({
        n_results: 100,
        where: {
          $and: expect.arrayContaining([
            { setupType: 'TREND_PULLBACK' },
            { side: 'BUY' },
            { trendScoreBand: 'TRANSITION' },
            { hourlyTrendDirection: 'BULLISH' },
            { outcomeKnownAtMs: { $lt: 1_786_012_800_000 } },
            { pair: 'EUR/USD' },
          ]),
        },
        include: ['metadatas', 'distances'],
      });
    } finally {
      globalThis.fetch = originalFetch;
      if (originalChromaUrl === undefined) delete process.env.CHROMA_URL;
      else process.env.CHROMA_URL = originalChromaUrl;
    }
  });

  test('bounds versioned FX experiences with scalar family filters and explicit deletion', async () => {
    const originalFetch = globalThis.fetch;
    const originalChromaUrl = process.env.CHROMA_URL;
    const requests: Array<{ input: string; method: string; body?: Record<string, unknown> }> = [];
    process.env.CHROMA_URL = 'http://chroma.test';
    globalThis.fetch = (async (input, init) => {
      const request = {
        input: String(input),
        method: init?.method ?? 'GET',
        ...(init?.body
          ? { body: JSON.parse(String(init.body)) as Record<string, unknown> }
          : {}),
      };
      requests.push(request);
      if (request.input.endsWith('/collections')) return Response.json({ id: 'fx-id' });
      if (request.input.endsWith('/query')) {
        return Response.json({ ids: [[]], metadatas: [[]], distances: [[]] });
      }
      if (request.input.endsWith('/count')) return Response.json(12);
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    try {
      const memory = new ChromaMemoryHub();
      await memory.commitFxExperience({
        id: 'experience-1',
        document: 'EURJPY trend pullback won',
        embedding: [0.2, 0.8],
        metadata: {
          experienceId: 'experience-1',
          pair: 'EURJPY',
          ...getPairFamilyMetadata('EURJPY'),
          setupType: 'TREND_PULLBACK',
          side: 'BUY',
          trendRegime: 'BULLISH',
          volatilityRegime: 'NORMAL',
          structureRegime: 'PULLBACK',
          session: 'LONDON',
          source: 'LIVE',
          strategyVersion: 'strategy-1',
          featureVersion: 'features-1',
          embeddingVersion: 'embedding-1',
          outcomeKnownAtMs: 123,
          netR: 1.2,
          mfeR: 1.6,
          maeR: -0.3,
          holdingMinutes: 45,
          targetBeforeStop: true,
          stopBeforeTarget: false,
          profitable: true,
          actualExecution: true,
          informationValue: 4.5,
          retrievalCount: 0,
          protectedMemory: true,
        },
      });
      await memory.queryFxExperiences({
        embedding: [0.2, 0.8],
        pair: 'EURJPY',
        family: 'jpy_pair',
        featureVersion: 'features-1',
        embeddingVersion: 'embedding-1',
      });
      expect(await memory.countFxExperiences('features-1', 'embedding-1')).toBe(12);
      await memory.deleteFxExperiences('features-1', 'embedding-1', ['experience-1']);

      expect(requests[0].body).toMatchObject({
        name: 'fx-experiences-features-1-embedding-1',
        metadata: { 'hnsw:space': 'cosine' },
      });
      expect(requests[1].body).toMatchObject({
        ids: ['experience-1'],
        metadatas: [expect.objectContaining({
          pair: 'EURJPY',
          family_eur_cross: true,
          family_jpy_pair: true,
        })],
      });
      expect(requests[2].body).toMatchObject({
        where: { $and: expect.arrayContaining([{ family_jpy_pair: true }]) },
      });
      expect(requests[3]).toMatchObject({ method: 'GET' });
      expect(requests[4].body).toEqual({ ids: ['experience-1'] });
    } finally {
      globalThis.fetch = originalFetch;
      if (originalChromaUrl === undefined) delete process.env.CHROMA_URL;
      else process.env.CHROMA_URL = originalChromaUrl;
    }
  });

  test('creates scale-neutral structural signatures', () => {
    expect(createStructuralShapeSignature([1, 2, 3, 4, 5]))
      .toBe(createStructuralShapeSignature([10, 20, 30, 40, 50]));
    expect(createStructuralShapeSignature([2, 2, 2])).toBe('b0:0.00 b1:0.00 b2:0.00');
  });

});