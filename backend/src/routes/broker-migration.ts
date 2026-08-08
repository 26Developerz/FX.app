import type { FastifyReply, FastifyRequest } from 'fastify';
import type { App } from '../index.js';

const migrationResponse = {
  error: 'Broker migration in progress',
  code: 'BROKER_NOT_CONFIGURED',
};

export async function registerBrokerMigrationRoutes(app: App): Promise<void> {
  const requireAuth = app.requireAuth();

  const unavailable = async (request: FastifyRequest, reply: FastifyReply) => {
    const session = await requireAuth(request, reply);
    if (!session) return;
    return reply.status(503).send(migrationResponse);
  };

  for (const path of [
    '/api/broker/credentials',
    '/api/broker/account',
    '/api/broker/prices',
    '/api/broker/instruments',
    '/api/broker/daily-movers',
    '/api/trading/status',
    '/api/trading/start',
    '/api/trading/stop',
    '/api/trading/close-all',
    '/api/trading/analytics/chroma',
    '/api/trading/advisor/evaluate',
    '/api/trading/advisor/market-structure',
    '/api/trading/advisor/execution-preview',
    '/api/trading/advisor/outcome',
    '/api/trading/export-session',
    '/api/engine/pairs',
    '/api/trades',
  ]) {
    app.fastify.get(path, unavailable);
    app.fastify.post(path, unavailable);
  }

  app.fastify.get('/api/trades/:id', unavailable);
  app.fastify.post('/api/trades/:id', unavailable);
}