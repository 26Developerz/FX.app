import { expect, test } from 'bun:test';
import { TradingEngine } from '../src/services/trading-engine';

test('does not await database persistence on the protected-entry path', async () => {
  let resolveInsert: (() => void) | undefined;
  let insertStarted = false;
  const insertBlocked = new Promise<void>((resolve) => {
    resolveInsert = resolve;
  });
  const app = {
    db: {
      insert: () => ({
        values: () => {
          insertStarted = true;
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
  expect(internalEngine.volatileTrades.has('trade-1')).toBe(true);

  resolveInsert?.();
  await insertBlocked;
  await Promise.resolve();

  expect(internalEngine.volatileTrades.has('trade-1')).toBe(false);
});
