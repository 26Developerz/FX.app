import type { FastifyRequest, FastifyReply } from 'fastify';
import { eq, and, sql } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import { TradingEngine } from '../services/trading-engine.js';
import { updateSignalOutcome } from '../services/signal-outcomes.js';
import { scanInstruments } from '../services/instrument-scanner.js';
import { DEFAULT_INSTRUMENTS } from '../config/trading-instruments.js';
import { resolveOandaCredentials } from '../config/oanda-credentials.js';
import {
  buildSessionExport,
  writeSessionExport,
} from '../services/session-export.js';
import { TradeMemory, calculateProfitPips } from '../services/trade-memory.js';

interface TradeListQuery {
  status?: 'open' | 'closed' | 'cancelled';
  limit?: string;
  offset?: string;
}

interface TradeParams {
  id: string;
}

const activeEngines = new Map<string, TradingEngine>();

async function launchTradingEngine(
  app: App,
  userId: string,
  selectedPairs: string[]
): Promise<void> {
  if (activeEngines.has(userId)) return;

  const openTrades = await app.db
    .select({ instrument: schema.trades.instrument })
    .from(schema.trades)
    .where(
      and(
        eq(schema.trades.userId, userId),
        eq(schema.trades.status, 'open')
      )
    );
  const instruments = [
    ...new Set([
      ...selectedPairs,
      ...openTrades.map((trade) => trade.instrument),
    ]),
  ];
  const engine = new TradingEngine(app, userId, instruments);
  activeEngines.set(userId, engine);

  void engine
    .start()
    .catch((error) => {
      app.logger.error({ err: error, userId }, 'Trading engine crashed');
    })
    .finally(() => {
      if (activeEngines.get(userId) === engine) {
        activeEngines.delete(userId);
      }
    });
}

function parseSelectedPairs(value: string | null): string[] {
  if (!value) return [...DEFAULT_INSTRUMENTS];

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((pair) => typeof pair === 'string')
      ? parsed
      : [...DEFAULT_INSTRUMENTS];
  } catch {
    return [...DEFAULT_INSTRUMENTS];
  }
}

async function archiveClosedTradeWithoutEngine(
  accountId: string,
  apiKey: string,
  environment: 'practice' | 'live',
  trade: typeof schema.trades.$inferSelect,
  closePrice: number,
  realizedPnl: number
): Promise<boolean> {
  const tradeMemory = new TradeMemory();
  const context = await tradeMemory.getOpenTradeContext(trade.oandaTradeId);
  if (!context) return false;

  const baseUrl =
    environment === 'live'
      ? 'https://api-fxtrade.oanda.com/v3'
      : 'https://api-fxpractice.oanda.com/v3';
  const response = await fetch(
    `${baseUrl}/accounts/${accountId}/instruments?instruments=${encodeURIComponent(trade.instrument)}`,
    { headers: { Authorization: `Bearer ${apiKey}` } }
  );
  if (!response.ok) {
    throw new Error(`Failed to fetch instrument precision: ${response.status}`);
  }
  const data = (await response.json()) as {
    instruments?: Array<{ pipLocation?: number }>;
  };
  const pipLocation = data.instruments?.[0]?.pipLocation;
  if (!Number.isInteger(pipLocation)) {
    throw new Error(`Missing pip location for ${trade.instrument}`);
  }

  await tradeMemory.recordOutcome(
    trade.oandaTradeId,
    context,
    realizedPnl,
    calculateProfitPips(
      trade.direction,
      trade.entryPrice,
      closePrice,
      pipLocation
    )
  );
  await tradeMemory.forgetOpenTrade(trade.oandaTradeId);
  return true;
}

export async function registerTradingRoutes(app: App): Promise<void> {
  const requireAuth = app.requireAuth();

  app.fastify.post(
    '/api/trading/start',
    {
      schema: {
        description: 'Start automated trading session',
        tags: ['trading'],
        response: {
          200: {
            description: 'Trading session started',
            type: 'object',
            properties: {
              id: { type: 'string' },
              is_running: { type: 'boolean' },
              started_at: { type: 'string', format: 'date-time' },
              stopped_at: { type: ['string', 'null'], format: 'date-time' },
              total_trades: { type: 'integer' },
              winning_trades: { type: 'integer' },
              total_pnl: { type: 'number' },
              win_rate: { type: 'number' },
              created_at: { type: 'string', format: 'date-time' },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
          400: { type: 'object', properties: { error: { type: 'string' } } },
          404: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      app.logger.info({ userId }, 'Starting trading session');

      try {
        const cred = await resolveOandaCredentials(userId, app.db);

        if (!cred || !cred.isActive) {
          app.logger.warn({ userId }, 'OANDA credentials not found or inactive for trading start');
          return reply.status(404).send({ error: 'OANDA credentials not configured' });
        }

        if (cred.environment !== 'practice') {
          app.logger.warn({ userId }, 'Refusing to start test engine with live credentials');
          return reply.status(400).send({
            error: 'Automated testing requires an OANDA practice account',
          });
        }

        let selectedPairs: string[] = [...DEFAULT_INSTRUMENTS];
        try {
          const scanResult = await scanInstruments(userId, app.db);
          selectedPairs = scanResult.top_pairs.map((pair) => pair.instrument);
          app.logger.info(
            { userId, pairCount: selectedPairs.length },
            'Resolved all broker-supported instruments'
          );
        } catch (scanError) {
          app.logger.warn(
            { err: scanError, userId },
            'Failed to scan instruments; using configured fallback instruments'
          );
        }

        let tradingSession = await app.db.query.tradingSessions.findFirst({
          where: eq(schema.tradingSessions.userId, userId),
        });

        const now = new Date();

        if (!tradingSession) {
          const result = await app.db
            .insert(schema.tradingSessions)
            .values({
              userId,
              isRunning: true,
              startedAt: now,
              selectedPairs: JSON.stringify(selectedPairs),
              pairsSelectedAt: now,
            })
            .returning();
          tradingSession = result[0];
        } else {
          const updated = await app.db
            .update(schema.tradingSessions)
            .set({
              isRunning: true,
              startedAt: now,
              stoppedAt: null,
              selectedPairs: JSON.stringify(selectedPairs),
              pairsSelectedAt: now,
            })
            .where(eq(schema.tradingSessions.id, tradingSession.id))
            .returning();
          tradingSession = updated[0];
        }

        await launchTradingEngine(app, userId, selectedPairs);

        app.logger.info(
          { userId, pairCount: selectedPairs.length, pairs: selectedPairs.join(',') },
          'Starting trading session with selected pairs'
        );

        const winRate =
          tradingSession.totalTrades > 0
            ? tradingSession.winningTrades / tradingSession.totalTrades
            : 0;

        app.logger.info({ userId, sessionId: tradingSession.id }, 'Trading session started');

        return {
          id: tradingSession.id,
          is_running: tradingSession.isRunning,
          started_at: tradingSession.startedAt?.toISOString() || null,
          stopped_at: tradingSession.stoppedAt?.toISOString() || null,
          total_trades: tradingSession.totalTrades,
          winning_trades: tradingSession.winningTrades,
          total_pnl: tradingSession.totalPnl,
          win_rate: winRate,
          created_at: tradingSession.createdAt.toISOString(),
        };
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to start trading session');
        throw error;
      }
    }
  );

  app.fastify.post(
    '/api/trading/stop',
    {
      schema: {
        description: 'Stop automated trading session',
        tags: ['trading'],
        response: {
          200: {
            description: 'Trading session stopped',
            type: 'object',
            properties: {
              id: { type: 'string' },
              is_running: { type: 'boolean' },
              started_at: { type: 'string', format: 'date-time' },
              stopped_at: { type: ['string', 'null'], format: 'date-time' },
              total_trades: { type: 'integer' },
              winning_trades: { type: 'integer' },
              total_pnl: { type: 'number' },
              win_rate: { type: 'number' },
              created_at: { type: 'string', format: 'date-time' },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      app.logger.info({ userId }, 'Stopping trading session');

      try {
        const engine = activeEngines.get(userId);
        if (engine) {
          engine.cancel();
          activeEngines.delete(userId);
        }

        const tradingSession = await app.db.query.tradingSessions.findFirst({
          where: eq(schema.tradingSessions.userId, userId),
        });

        if (!tradingSession) {
          app.logger.warn({ userId }, 'Trading session not found');
          return reply.status(404).send({ error: 'Trading session not found' });
        }

        const now = new Date();
        const updated = await app.db
          .update(schema.tradingSessions)
          .set({
            isRunning: false,
            stoppedAt: now,
          })
          .where(eq(schema.tradingSessions.id, tradingSession.id))
          .returning();

        const ts = updated[0];
        const winRate = ts.totalTrades > 0 ? ts.winningTrades / ts.totalTrades : 0;

        app.logger.info({ userId, sessionId: ts.id }, 'Trading session stopped');

        return {
          id: ts.id,
          is_running: ts.isRunning,
          started_at: ts.startedAt?.toISOString() || null,
          stopped_at: ts.stoppedAt?.toISOString() || null,
          total_trades: ts.totalTrades,
          winning_trades: ts.winningTrades,
          total_pnl: ts.totalPnl,
          win_rate: winRate,
          created_at: ts.createdAt.toISOString(),
        };
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to stop trading session');
        throw error;
      }
    }
  );

  app.fastify.get(
    '/api/trading/status',
    {
      schema: {
        description: 'Get current trading session status',
        tags: ['trading'],
        response: {
          200: {
            description: 'Trading session status',
            type: 'object',
            properties: {
              id: { type: 'string' },
              is_running: { type: 'boolean' },
              started_at: { type: 'string', format: 'date-time' },
              stopped_at: { type: ['string', 'null'], format: 'date-time' },
              total_trades: { type: 'integer' },
              winning_trades: { type: 'integer' },
              total_pnl: { type: 'number' },
              win_rate: { type: 'number' },
              created_at: { type: 'string', format: 'date-time' },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
          404: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      app.logger.info({ userId }, 'Fetching trading session status');

      try {
        const tradingSession = await app.db.query.tradingSessions.findFirst({
          where: eq(schema.tradingSessions.userId, userId),
        });

        if (!tradingSession) {
          app.logger.warn({ userId }, 'Trading session not found');
          return reply.status(404).send({ error: 'Trading session not found' });
        }

        const winRate =
          tradingSession.totalTrades > 0
            ? tradingSession.winningTrades / tradingSession.totalTrades
            : 0;

        app.logger.info({ userId }, 'Trading session status retrieved');

        return {
          id: tradingSession.id,
          is_running: tradingSession.isRunning,
          started_at: tradingSession.startedAt?.toISOString() || null,
          stopped_at: tradingSession.stoppedAt?.toISOString() || null,
          total_trades: tradingSession.totalTrades,
          winning_trades: tradingSession.winningTrades,
          total_pnl: tradingSession.totalPnl,
          win_rate: winRate,
          created_at: tradingSession.createdAt.toISOString(),
        };
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to fetch trading session status');
        throw error;
      }
    }
  );

  app.fastify.get<{ Querystring: TradeListQuery }>(
    '/api/trades',
    {
      schema: {
        description: 'List all trades for current user',
        tags: ['trades'],
        querystring: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['open', 'closed', 'cancelled'] },
            limit: { type: 'string' },
            offset: { type: 'string' },
          },
        },
        response: {
          200: {
            description: 'Trade list retrieved',
            type: 'object',
            properties: {
              trades: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    oanda_trade_id: { type: 'string' },
                    instrument: { type: 'string' },
                    direction: { type: 'string' },
                    units: { type: 'number' },
                    entry_price: { type: 'number' },
                    current_price: { type: ['number', 'null'] },
                    stop_loss: { type: ['number', 'null'] },
                    take_profit: { type: ['number', 'null'] },
                    trailing_stop_distance: { type: ['number', 'null'] },
                    status: { type: 'string' },
                    pnl: { type: ['number', 'null'] },
                    opened_at: { type: 'string', format: 'date-time' },
                    closed_at: { type: ['string', 'null'], format: 'date-time' },
                    created_at: { type: 'string', format: 'date-time' },
                  },
                },
              },
              total: { type: 'integer' },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest<{ Querystring: TradeListQuery }>, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      const limit = Math.min(parseInt(request.query.limit || '50'), 500);
      const offset = parseInt(request.query.offset || '0');
      const status = request.query.status;

      app.logger.info({ userId, limit, offset, status }, 'Fetching trades');

      try {
        const conditions = [eq(schema.trades.userId, userId)];
        if (status) {
          conditions.push(eq(schema.trades.status, status as 'open' | 'closed' | 'cancelled'));
        }

        const trades = await app.db
          .select()
          .from(schema.trades)
          .where(and(...conditions))
          .limit(limit)
          .offset(offset);

        const countResult = await app.db
          .select()
          .from(schema.trades)
          .where(and(...conditions));

        const serialized = trades.map((t) => ({
          id: t.id,
          oanda_trade_id: t.oandaTradeId,
          instrument: t.instrument,
          direction: t.direction,
          units: t.units,
          entry_price: t.entryPrice,
          current_price: t.currentPrice,
          stop_loss: t.stopLoss,
          take_profit: t.takeProfit,
          trailing_stop_distance: t.trailingStopDistance,
          status: t.status,
          pnl: t.pnl,
          opened_at: t.openedAt.toISOString(),
          closed_at: t.closedAt?.toISOString() || null,
          created_at: t.createdAt.toISOString(),
        }));

        app.logger.info({ userId, count: trades.length }, 'Trades retrieved');

        return {
          trades: serialized,
          total: countResult.length,
        };
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to fetch trades');
        throw error;
      }
    }
  );

  app.fastify.get<{ Params: TradeParams }>(
    '/api/trades/:id',
    {
      schema: {
        description: 'Get a single trade by ID',
        tags: ['trades'],
        params: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string', format: 'uuid' },
          },
        },
        response: {
          200: {
            description: 'Trade retrieved',
            type: 'object',
            properties: {
              id: { type: 'string' },
              oanda_trade_id: { type: 'string' },
              instrument: { type: 'string' },
              direction: { type: 'string' },
              units: { type: 'number' },
              entry_price: { type: 'number' },
              current_price: { type: ['number', 'null'] },
              stop_loss: { type: ['number', 'null'] },
              take_profit: { type: ['number', 'null'] },
              trailing_stop_distance: { type: ['number', 'null'] },
              status: { type: 'string' },
              pnl: { type: ['number', 'null'] },
              opened_at: { type: 'string', format: 'date-time' },
              closed_at: { type: ['string', 'null'], format: 'date-time' },
              created_at: { type: 'string', format: 'date-time' },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
          404: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest<{ Params: TradeParams }>, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      const { id } = request.params;

      app.logger.info({ userId, tradeId: id }, 'Fetching trade');

      try {
        const trade = await app.db.query.trades.findFirst({
          where: and(
            eq(schema.trades.id, id),
            eq(schema.trades.userId, userId)
          ),
        });

        if (!trade) {
          app.logger.warn({ userId, tradeId: id }, 'Trade not found');
          return reply.status(404).send({ error: 'Trade not found' });
        }

        app.logger.info({ userId, tradeId: id }, 'Trade retrieved');

        return {
          id: trade.id,
          oanda_trade_id: trade.oandaTradeId,
          instrument: trade.instrument,
          direction: trade.direction,
          units: trade.units,
          entry_price: trade.entryPrice,
          current_price: trade.currentPrice,
          stop_loss: trade.stopLoss,
          take_profit: trade.takeProfit,
          trailing_stop_distance: trade.trailingStopDistance,
          status: trade.status,
          pnl: trade.pnl,
          opened_at: trade.openedAt.toISOString(),
          closed_at: trade.closedAt?.toISOString() || null,
          created_at: trade.createdAt.toISOString(),
        };
      } catch (error) {
        app.logger.error({ err: error, userId, tradeId: id }, 'Failed to fetch trade');
        throw error;
      }
    }
  );

  app.fastify.post(
    '/api/trading/close-all',
    {
      schema: {
        description: 'Close all open trades immediately',
        tags: ['trading'],
        response: {
          200: {
            description: 'Trades closed',
            type: 'object',
            properties: {
              closed_count: { type: 'integer' },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
          404: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      app.logger.info({ userId }, 'Closing all open trades');

      try {
        const cred = await resolveOandaCredentials(userId, app.db);

        if (!cred || !cred.isActive) {
          app.logger.warn({ userId }, 'OANDA credentials not found or inactive');
          return reply.status(404).send({ error: 'OANDA credentials not configured' });
        }

        const openTrades = await app.db
          .select()
          .from(schema.trades)
          .where(
            and(
              eq(schema.trades.userId, userId),
              eq(schema.trades.status, 'open')
            )
          );

        let closedCount = 0;

        for (const trade of openTrades) {
          try {
            const closeUrl = `${
              cred.environment === 'live'
                ? 'https://api-fxtrade.oanda.com/v3'
                : 'https://api-fxpractice.oanda.com/v3'
            }/accounts/${cred.accountId}/trades/${trade.oandaTradeId}/close`;

            const response = await fetch(closeUrl, {
              method: 'PUT',
              headers: {
                Authorization: `Bearer ${cred.apiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ units: 'ALL' }),
            });

            if (response.ok) {
              const data = (await response.json()) as {
                orderFillTransaction?: {
                  price?: string;
                  pl?: string;
                  time?: string;
                };
              };
              const fill = data.orderFillTransaction;
              const parsedClosePrice = parseFloat(fill?.price || '');
              const realizedPnl = parseFloat(fill?.pl || '');
              if (!Number.isFinite(realizedPnl)) {
                throw new Error(`Missing realized P&L for trade ${trade.oandaTradeId}`);
              }

              const fillTime = fill?.time ? new Date(fill.time) : new Date();
              const closedAt = Number.isNaN(fillTime.getTime())
                ? new Date()
                : fillTime;

              await updateSignalOutcome(
                app,
                trade.signalHistoryId,
                realizedPnl,
                closedAt
              );

              const reconciled = await app.db.transaction(async (transaction) => {
                const updated = await transaction
                  .update(schema.trades)
                  .set({
                    status: 'closed',
                    currentPrice: Number.isFinite(parsedClosePrice)
                      ? parsedClosePrice
                      : trade.currentPrice,
                    pnl: realizedPnl,
                    closedAt,
                  })
                  .where(
                    and(
                      eq(schema.trades.id, trade.id),
                      eq(schema.trades.status, 'open')
                    )
                  )
                  .returning({ id: schema.trades.id });

                if (updated.length === 0) return false;

                await transaction
                  .update(schema.tradingSessions)
                  .set({
                    totalTrades: sql`${schema.tradingSessions.totalTrades} + 1`,
                    winningTrades: sql`${schema.tradingSessions.winningTrades} + ${
                      realizedPnl > 0 ? 1 : 0
                    }`,
                    totalPnl: sql`${schema.tradingSessions.totalPnl} + ${realizedPnl}`,
                  })
                  .where(eq(schema.tradingSessions.userId, userId));

                return true;
              });

              if (!reconciled) continue;

              const closePrice = Number.isFinite(parsedClosePrice)
                ? parsedClosePrice
                : trade.currentPrice;
              if (closePrice) {
                try {
                  const engine = activeEngines.get(userId);
                  if (engine) {
                    await engine.archiveClosedTradeMemory(
                      cred.accountId,
                      cred.apiKey,
                      cred.environment,
                      trade.oandaTradeId,
                      trade.instrument,
                      trade.direction,
                      trade.entryPrice,
                      closePrice,
                      realizedPnl
                    );
                  } else {
                    await archiveClosedTradeWithoutEngine(
                      cred.accountId,
                      cred.apiKey,
                      cred.environment,
                      trade,
                      closePrice,
                      realizedPnl
                    );
                  }
                } catch (error) {
                  app.logger.error(
                    {
                      err: error,
                      userId,
                      tradeId: trade.id,
                      oandaTradeId: trade.oandaTradeId,
                    },
                    'Failed to archive manually closed trade memory'
                  );
                }
              }

              closedCount++;
            } else {
              app.logger.error(
                {
                  userId,
                  tradeId: trade.id,
                  oandaTradeId: trade.oandaTradeId,
                  status: response.status,
                },
                'OANDA rejected trade close request'
              );
            }
          } catch (error) {
            app.logger.error(
              { err: error, tradeId: trade.id },
              'Failed to close individual trade'
            );
          }
        }

        app.logger.info({ userId, closedCount }, 'Trades closed successfully');

        return { closed_count: closedCount };
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to close all trades');
        throw error;
      }
    }
  );

  app.fastify.get(
    '/api/engine/pairs',
    {
      schema: {
        description: 'Get current trading session selected pairs',
        tags: ['trading'],
        response: {
          200: {
            description: 'Current pairs',
            type: 'object',
            properties: {
              pairs: {
                type: 'array',
                items: { type: 'string' },
              },
              selected_at: { type: ['string', 'null'], format: 'date-time' },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      app.logger.info({ userId }, 'Fetching current trading pairs');

      try {
        const tradingSession = await app.db.query.tradingSessions.findFirst({
          where: eq(schema.tradingSessions.userId, userId),
        });

        if (!tradingSession || !tradingSession.isRunning) {
          app.logger.info({ userId }, 'No active trading session');
          return {
            pairs: [],
            selected_at: null,
          };
        }

        if (!tradingSession.selectedPairs) {
          app.logger.info({ userId }, 'No selected pairs in session');
          return {
            pairs: [],
            selected_at: null,
          };
        }

        try {
          const pairs = JSON.parse(tradingSession.selectedPairs);
          app.logger.info({ userId, pairCount: pairs.length }, 'Pairs retrieved');

          return {
            pairs,
            selected_at: tradingSession.pairsSelectedAt?.toISOString() || null,
          };
        } catch (parseErr) {
          app.logger.warn(
            { err: parseErr, userId },
            'Failed to parse selected pairs'
          );
          return {
            pairs: [],
            selected_at: null,
          };
        }
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to fetch pairs');
        throw error;
      }
    }
  );

  const runningSessions = await app.db
    .select({
      userId: schema.tradingSessions.userId,
      selectedPairs: schema.tradingSessions.selectedPairs,
    })
    .from(schema.tradingSessions)
    .where(eq(schema.tradingSessions.isRunning, true));

  for (const runningSession of runningSessions) {
    let selectedPairs = parseSelectedPairs(runningSession.selectedPairs);
    try {
      const scanResult = await scanInstruments(runningSession.userId, app.db);
      selectedPairs = scanResult.top_pairs.map((pair) => pair.instrument);
      const selectedAt = new Date(scanResult.selected_at);
      await app.db
        .update(schema.tradingSessions)
        .set({
          selectedPairs: JSON.stringify(selectedPairs),
          pairsSelectedAt: Number.isNaN(selectedAt.getTime())
            ? new Date()
            : selectedAt,
        })
        .where(eq(schema.tradingSessions.userId, runningSession.userId));
    } catch (error) {
      app.logger.warn(
        { err: error, userId: runningSession.userId },
        'Failed to refresh supported instruments; using persisted scan results'
      );
    }

    if (selectedPairs.length === 0) {
      app.logger.error(
        { userId: runningSession.userId },
        'Cannot resume trading session without scanned instruments'
      );
      continue;
    }

    await launchTradingEngine(
      app,
      runningSession.userId,
      selectedPairs
    );
  }

  app.fastify.post(
    '/api/trading/export-session',
    {
      schema: {
        description: 'Export persisted trade history and session metrics to JSON',
        tags: ['trading'],
        response: {
          200: {
            description: 'Session analytics exported',
            type: 'object',
            properties: {
              filename: { type: 'string' },
              trade_count: { type: 'integer' },
              metrics: { type: 'object', additionalProperties: { type: 'number' } },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      const rows = await app.db
        .select({
          id: schema.trades.id,
          instrument: schema.trades.instrument,
          direction: schema.trades.direction,
          entryPrice: schema.trades.entryPrice,
          currentPrice: schema.trades.currentPrice,
          pnl: schema.trades.pnl,
          status: schema.trades.status,
          openedAt: schema.trades.openedAt,
        })
        .from(schema.trades)
        .where(eq(schema.trades.userId, userId));

      const payload = buildSessionExport(rows);
      const filename = await writeSessionExport(payload);

      app.logger.info(
        { userId, filename, tradeCount: payload.history.length },
        'Exported persisted session analytics'
      );

      return {
        filename,
        trade_count: payload.history.length,
        metrics: payload.metrics,
      };
    }
  );

  if (runningSessions.length > 0) {
    app.logger.info(
      { sessionCount: runningSessions.length },
      'Resumed persisted trading engines'
    );
  }
}
