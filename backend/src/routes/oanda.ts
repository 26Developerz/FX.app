import type { FastifyRequest, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import { encryptApiKey } from '../config/encryption.js';
import {
  scanInstruments,
  selectSupportedAccountInstruments,
} from '../services/instrument-scanner.js';
import { resolveOandaCredentials } from '../config/oanda-credentials.js';

interface OandaCredentialsBody {
  api_key: string;
  account_id: string;
  environment: 'practice' | 'live';
}

interface AccountSummaryResponse {
  balance: number;
  unrealized_pnl: number;
  realized_pnl: number;
  open_trade_count: number;
  currency: string;
  margin_used: number;
  margin_available: number;
}

interface PriceQuote {
  instrument: string;
  bid: number;
  ask: number;
  spread: number;
  timestamp: string;
}

const OANDA_PRACTICE_BASE = 'https://api-fxpractice.oanda.com/v3';
const OANDA_LIVE_BASE = 'https://api-fxtrade.oanda.com/v3';

async function callOandaApi(
  method: string,
  path: string,
  apiKey: string,
  environment: string,
  body?: object
): Promise<Response> {
  const baseUrl = environment === 'live' ? OANDA_LIVE_BASE : OANDA_PRACTICE_BASE;
  const url = `${baseUrl}${path}`;

  let attempts = 0;
  while (attempts < 2) {
    attempts++;
    try {
      const response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (response.status === 429) {
        if (attempts < 2) {
          await new Promise((r) => setTimeout(r, 5000));
          continue;
        }
      }

      return response;
    } catch (error) {
      if (attempts < 2) {
        await new Promise((r) => setTimeout(r, 5000));
      } else {
        throw error;
      }
    }
  }

  throw new Error('Failed to call OANDA API');
}

export async function registerOandaRoutes(app: App): Promise<void> {
  const requireAuth = app.requireAuth();

  app.fastify.post<{ Body: OandaCredentialsBody }>(
    '/api/oanda/credentials',
    {
      schema: {
        description: 'Save or update OANDA API credentials',
        tags: ['oanda'],
        body: {
          type: 'object',
          required: ['api_key', 'account_id', 'environment'],
          properties: {
            api_key: { type: 'string' },
            account_id: { type: 'string' },
            environment: { type: 'string', enum: ['practice', 'live'] },
          },
        },
        response: {
          201: {
            description: 'Credentials verified and saved successfully',
            type: 'object',
            properties: {
              id: { type: 'string' },
              account_id: { type: 'string' },
              api_key_masked: { type: 'string' },
              environment: { type: 'string' },
              is_active: { type: 'boolean' },
              authenticated: { type: 'boolean' },
              balance: { type: 'number' },
              currency: { type: 'string' },
              created_at: { type: 'string', format: 'date-time' },
            },
          },
          400: { type: 'object', properties: { error: { type: 'string' } } },
          401: { type: 'object', properties: { error: { type: 'string' } } },
          502: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest<{ Body: OandaCredentialsBody }>, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      const { api_key, account_id, environment } = request.body;

      app.logger.info({ userId, account_id, environment }, 'Saving OANDA credentials');

      try {
        const verificationResponse = await callOandaApi(
          'GET',
          `/accounts/${account_id}/summary`,
          api_key,
          environment
        );

        if (verificationResponse.status === 401 || verificationResponse.status === 403) {
          app.logger.warn(
            { userId, account_id, environment },
            'OANDA credential verification failed'
          );
          return reply.status(400).send({ error: 'Invalid OANDA API key' });
        }

        if (verificationResponse.status === 404) {
          app.logger.warn(
            { userId, account_id, environment },
            'OANDA account verification failed'
          );
          return reply.status(400).send({ error: 'OANDA account not found' });
        }

        if (!verificationResponse.ok) {
          app.logger.error(
            { userId, account_id, environment, status: verificationResponse.status },
            'OANDA verification request failed'
          );
          return reply.status(502).send({ error: 'Unable to verify OANDA credentials' });
        }

        const verificationData = (await verificationResponse.json()) as {
          account?: { balance?: string; currency?: string };
        };
        const parsedBalance = parseFloat(verificationData.account?.balance || '0');
        const balance = Number.isFinite(parsedBalance) ? parsedBalance : 0;
        const currency = verificationData.account?.currency || 'USD';
        const encrypted = encryptApiKey(api_key);

        const result = await app.db
          .insert(schema.oandaCredentials)
          .values({
            userId,
            apiKey: encrypted,
            accountId: account_id,
            environment: environment as 'practice' | 'live',
            isActive: true,
          })
          .onConflictDoUpdate({
            target: schema.oandaCredentials.userId,
            set: {
              apiKey: encrypted,
              accountId: account_id,
              environment: environment as 'practice' | 'live',
              isActive: true,
              updatedAt: new Date(),
            },
          })
          .returning();

        const cred = result[0];
        const masked = api_key.slice(0, 4) + '...' + api_key.slice(-4);

        app.logger.info({ credentialId: cred.id }, 'OANDA credentials saved successfully');

        return reply.status(201).send({
          id: cred.id,
          account_id: cred.accountId,
          api_key_masked: masked,
          environment: cred.environment,
          is_active: cred.isActive,
          authenticated: true,
          balance,
          currency,
          created_at: cred.createdAt.toISOString(),
        });
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to save OANDA credentials');
        return reply.status(502).send({ error: 'Unable to verify OANDA credentials' });
      }
    }
  );

  app.fastify.get(
    '/api/oanda/credentials',
    {
      schema: {
        description: 'Get OANDA credentials (masked)',
        tags: ['oanda'],
        response: {
          200: {
            description: 'Credentials retrieved',
            type: 'object',
            properties: {
              id: { type: 'string' },
              account_id: { type: 'string' },
              api_key_masked: { type: 'string' },
              environment: { type: 'string' },
              is_active: { type: 'boolean' },
              connected: { type: 'boolean' },
              source: { type: 'string', enum: ['environment', 'database'] },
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
      app.logger.info({ userId }, 'Fetching OANDA credentials');

      try {
        const cred = await resolveOandaCredentials(userId, app.db);

        if (!cred) {
          app.logger.warn({ userId }, 'OANDA credentials not found');
          return reply.status(404).send({ error: 'Credentials not found' });
        }

        const masked = cred.apiKey.slice(0, 4) + '...' + cred.apiKey.slice(-4);

        app.logger.info({ userId }, 'OANDA credentials retrieved');

        return {
          id: cred.source,
          account_id: cred.accountId,
          api_key_masked: masked,
          environment: cred.environment,
          is_active: cred.isActive,
          connected: true,
          source: cred.source,
          created_at: new Date().toISOString(),
        };
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to fetch OANDA credentials');
        throw error;
      }
    }
  );

  app.fastify.get(
    '/api/oanda/account',
    {
      schema: {
        description: 'Fetch live account summary from OANDA',
        tags: ['oanda'],
        response: {
          200: {
            description: 'Account summary retrieved',
            type: 'object',
            properties: {
              balance: { type: 'number' },
              unrealized_pnl: { type: 'number' },
              realized_pnl: { type: 'number' },
              open_trade_count: { type: 'integer' },
              currency: { type: 'string' },
              margin_used: { type: 'number' },
              margin_available: { type: 'number' },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
          404: { type: 'object', properties: { error: { type: 'string' } } },
          502: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      app.logger.info({ userId }, 'Fetching account summary from OANDA');

      try {
        const cred = await resolveOandaCredentials(userId, app.db);

        if (!cred) {
          app.logger.warn({ userId }, 'OANDA credentials not found for account summary');
          return reply.status(404).send({ error: 'Credentials not found' });
        }

        const response = await callOandaApi(
          'GET',
          `/accounts/${cred.accountId}/summary`,
          cred.apiKey,
          cred.environment
        );

        if (!response.ok) {
          app.logger.error(
            { userId, status: response.status },
            'OANDA API call failed for account summary'
          );
          return reply.status(502).send({ error: 'Failed to fetch account data' });
        }

        const data = (await response.json()) as {
          account?: {
            balance?: string;
            unrealizedPL?: string;
            pl?: string;
            resettablePL?: string;
            realizedPL?: string;
            openTradeCount?: number;
            currency?: string;
            marginUsed?: string;
            marginAvailable?: string;
          };
        };

        const account = data.account || {};

        app.logger.info(
          {
            userId,
            balance: account.balance,
            openTrades: account.openTradeCount,
          },
          'Account summary retrieved successfully'
        );

        return {
          balance: parseFloat(account.balance || '0'),
          unrealized_pnl: parseFloat(account.unrealizedPL || '0'),
          realized_pnl: parseFloat(
            account.pl || account.realizedPL || account.resettablePL || '0'
          ),
          open_trade_count: account.openTradeCount || 0,
          currency: account.currency || 'USD',
          margin_used: parseFloat(account.marginUsed || '0'),
          margin_available: parseFloat(account.marginAvailable || '0'),
        };
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to fetch account summary');
        return reply.status(502).send({ error: 'Failed to fetch account data' });
      }
    }
  );

  app.fastify.get(
    '/api/oanda/prices',
    {
      schema: {
        description: 'Get latest prices for tracked currency pairs',
        tags: ['oanda'],
        response: {
          200: {
            description: 'Prices retrieved',
            type: 'object',
            properties: {
              prices: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    instrument: { type: 'string' },
                    bid: { type: 'number' },
                    ask: { type: 'number' },
                    spread: { type: 'number' },
                    timestamp: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
          },
          401: { type: 'object', properties: { error: { type: 'string' } } },
          404: { type: 'object', properties: { error: { type: 'string' } } },
          502: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;

      try {
        const cred = await resolveOandaCredentials(userId, app.db);

        if (!cred) {
          app.logger.warn({ userId }, 'OANDA credentials not found for prices');
          return reply.status(404).send({ error: 'Credentials not found' });
        }

        const instrumentsResponse = await callOandaApi(
          'GET',
          `/accounts/${cred.accountId}/instruments`,
          cred.apiKey,
          cred.environment
        );

        if (!instrumentsResponse.ok) {
          app.logger.error(
            { userId, status: instrumentsResponse.status },
            'OANDA API call failed for instruments'
          );
          return reply.status(502).send({ error: 'Failed to fetch instruments' });
        }

        const instrumentsData = (await instrumentsResponse.json()) as {
          instruments?: Array<{ name?: string }>;
        };
        const instruments = selectSupportedAccountInstruments(
          instrumentsData.instruments || []
        ).join(',');

        app.logger.info({ userId, instruments }, 'Fetching prices from OANDA');

        if (!instruments) {
          return { prices: [] };
        }

        const response = await callOandaApi(
          'GET',
          `/accounts/${cred.accountId}/pricing?instruments=${instruments}`,
          cred.apiKey,
          cred.environment
        );

        if (!response.ok) {
          app.logger.error(
            { userId, status: response.status },
            'OANDA API call failed for prices'
          );
          return reply.status(502).send({ error: 'Failed to fetch prices' });
        }

        const data = (await response.json()) as {
          prices?: Array<{
            instrument?: string;
            bids?: Array<{ price?: string }>;
            asks?: Array<{ price?: string }>;
            time?: string;
          }>;
        };

        const prices: PriceQuote[] = [];
        for (const price of data.prices || []) {
          const bid = parseFloat(price.bids?.[0]?.price || '0');
          const ask = parseFloat(price.asks?.[0]?.price || '0');
          const spread = ask - bid;

          prices.push({
            instrument: price.instrument || '',
            bid,
            ask,
            spread,
            timestamp: price.time || new Date().toISOString(),
          });
        }

        app.logger.info(
          { userId, priceCount: prices.length },
          'Prices retrieved successfully'
        );

        return { prices };
      } catch (error) {
        app.logger.error({ err: error, userId }, 'Failed to fetch prices');
        return reply.status(502).send({ error: 'Failed to fetch prices' });
      }
    }
  );

  app.fastify.get(
    '/api/oanda/instruments',
    {
      schema: {
        description: 'Return every tradable instrument exposed by the OANDA account',
        tags: ['oanda'],
        response: {
          200: {
            description: 'Instruments scanned successfully',
            type: 'object',
            properties: {
              top_pairs: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    instrument: { type: 'string' },
                    display_name: { type: 'string' },
                    asset_class: {
                      type: 'string',
                      enum: ['forex', 'cryptocurrency', 'unsupported'],
                    },
                    activity_score: { type: 'number' },
                    spread_pips: { type: 'number' },
                    combined_score: { type: 'number' },
                    rank: { type: 'integer' },
                  },
                },
              },
              scanned_count: { type: 'integer' },
              selected_at: { type: 'string', format: 'date-time' },
            },
          },
          400: { type: 'object', properties: { error: { type: 'string' } } },
          401: { type: 'object', properties: { error: { type: 'string' } } },
          502: { type: 'object', properties: { error: { type: 'string' } } },
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireAuth(request, reply);
      if (!session) return;

      const userId = session.user.id;
      app.logger.info({ userId }, 'Scanning OANDA instruments');

      try {
        const result = await scanInstruments(userId, app.db);
        app.logger.info(
          { userId, pairs: result.top_pairs.map((p) => p.instrument) },
          'Instruments scanned successfully'
        );
        return result;
      } catch (error) {
        const err = error as any;
        app.logger.error({ err, userId }, 'Failed to scan instruments');

        if (err.code === 'NO_CREDENTIALS') {
          return reply
            .status(400)
            .send({ error: 'OANDA credentials not configured' });
        }

        if (err.code === 'INVALID_KEY') {
          return reply.status(400).send({ error: 'Invalid OANDA API key' });
        }

        if (err.code === 'OANDA_ERROR') {
          return reply.status(502).send({ error: `OANDA API error: ${err.message}` });
        }

        throw error;
      }
    }
  );
}
