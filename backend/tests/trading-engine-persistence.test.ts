import { expect, test } from 'bun:test';
import { TradingEngine } from '../src/services/trading-engine';

test('does not await database persistence on the protected-entry path', async () => {
  let resolveInsert: (() => void) | undefined;
  let insertStarted = false;
  let insertedTrade: Record<string, unknown> | undefined;
  const insertBlocked = new Promise<void>((resolve) => {
    resolveInsert = resolve;
  });
  const app = {
    db: {
      insert: () => ({
        values: (value: Record<string, unknown>) => {
          insertStarted = true;
          insertedTrade = value;
          return insertBlocked;
        },
      }),
    },
    logger: {
      info: () => undefined,
      error: () => undefined,
    },
  };
  const engine = new TradingEngine(app as never, 'user-1', ['CAD_JPY']);
  const trade = {
    userId: 'user-1',
    signalHistoryId: null,
    oandaTradeId: 'trade-1',
    instrument: 'CAD_JPY',
    direction: 'SHORT' as const,
    units: 1,
    entryPrice: 116.129,
    currentPrice: 116.129,
    stopLoss: 117.29,
    takeProfit: 112.645,
    trailingStopDistance: 1.16129,
    pnl: 0,
    openedAt: new Date('2026-07-28T16:06:11.000Z'),
  };
  const internalEngine = engine as unknown as {
    volatileTrades: Map<string, unknown>;
    trackVolatileTrade(value: typeof trade): void;
    persistVolatileTrade(value: typeof trade): void;
  };

  internalEngine.trackVolatileTrade(trade);
  internalEngine.persistVolatileTrade(trade);

  expect(insertStarted).toBe(true);
  expect(insertedTrade?.takeProfit).toBe(112.645);
  expect(internalEngine.volatileTrades.has('trade-1')).toBe(true);

  resolveInsert?.();
  await insertBlocked;
  await Promise.resolve();

  expect(internalEngine.volatileTrades.has('trade-1')).toBe(false);
});

test('creates a broker-hosted trailing stop with runtime credentials', async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = '';
  let requestInit: RequestInit | undefined;
  globalThis.fetch = (async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response('{}', { status: 201 });
  }) as typeof fetch;

  try {
    const engine = new TradingEngine({} as never, 'user-1', ['EUR_USD']);
    const internalEngine = engine as unknown as {
      createBrokerTrailingStop(
        accountId: string,
        apiKey: string,
        environment: string,
        tradeId: string,
        distance: number,
        displayPrecision: number
      ): Promise<void>;
    };

    await internalEngine.createBrokerTrailingStop(
      'account-1',
      'runtime-token',
      'practice',
      'trade-1',
      0.0015,
      5
    );

    expect(requestUrl).toBe(
      'https://api-fxpractice.oanda.com/v3/accounts/account-1/orders'
    );
    expect(requestInit?.headers).toMatchObject({
      Authorization: 'Bearer runtime-token',
    });
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      order: {
        type: 'TRAILING_STOP_LOSS',
        tradeID: 'trade-1',
        distance: '0.00150',
        timeInForce: 'GTC',
      },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('archives a closed trade with signed pips and clears its memory context', async () => {
  const recorded: unknown[][] = [];
  const forgotten: string[] = [];
  const app = {
    logger: {
      error: () => undefined,
    },
  };
  const engine = new TradingEngine(app as never, 'user-1', ['USD_JPY']);
  const context = {
    instrument: 'USD_JPY',
    side: 'SHORT' as const,
    strategy: 'BEARISH_ENGULFING_PULLBACK',
    session: 'NEW_YORK_SESSION',
    marketContext: 'M15 anchor SHORT',
    macroTrend: 'BEARISH_TREND' as const,
    averageVolatility: 0.5,
    triggerPrice: 150,
    actualFillPrice: 150.01,
    slippagePips: 1,
  };
  const internalEngine = engine as unknown as {
    tradeMemoryContexts: Map<string, typeof context>;
    tradeMemory: {
      getOpenTradeContext(tradeId: string): Promise<typeof context | null>;
      recordOutcome(...args: unknown[]): Promise<void>;
      forgetOpenTrade(tradeId: string): Promise<void>;
    };
    getInstrumentSpecification(): Promise<{ pipLocation: number }>;
  };
  internalEngine.tradeMemoryContexts.set('trade-1', context);
  internalEngine.tradeMemory.getOpenTradeContext = async () => null;
  internalEngine.tradeMemory.recordOutcome = async (...args) => {
    recorded.push(args);
  };
  internalEngine.tradeMemory.forgetOpenTrade = async (tradeId) => {
    forgotten.push(tradeId);
  };
  internalEngine.getInstrumentSpecification = async () => ({ pipLocation: -2 });

  const archived = await engine.archiveClosedTradeMemory(
    'account-1',
    'token-1',
    'practice',
    'trade-1',
    'USD_JPY',
    'SHORT',
    150,
    149.8,
    12.5
  );

  expect(archived).toBe(true);
  expect(recorded).toEqual([['trade-1', context, 12.5, 20]]);
  expect(forgotten).toEqual(['trade-1']);
  expect(internalEngine.tradeMemoryContexts.has('trade-1')).toBe(false);
});
