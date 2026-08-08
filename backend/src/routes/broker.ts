import { and, desc, eq, sql } from 'drizzle-orm';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { getIBKRConfig } from '../config/ibkr-config.js';
import { RuntimeStateManager } from '../config/runtime-state-manager.js';
import { DEFAULT_INSTRUMENTS } from '../config/trading-instruments.js';
import * as schema from '../db/schema/schema.js';
import {
  calculateAdverseSlippagePips,
  createExecutionPreview,
  type PreviewAction,
} from '../services/execution-preview-advisor.js';
import type { App } from '../index.js';
import { HighActivityStrategyAdvisor } from '../services/high-activity-strategy-advisor.js';
import { IBKRClient, type IBKRHistoricalBar } from '../services/ibkr-client.js';
import { BrokerIntentReconciler } from '../services/broker-intent-reconciler.js';
import { DurableIntentStore } from '../services/durable-intent-store.js';
import { DurableProtectiveActionStore } from '../services/durable-protective-action-store.js';
import { ProtectiveActionCoordinator } from '../services/protective-action-coordinator.js';
import { TradingEnvironmentManager } from '../services/trading-environment-manager.js';
import { LiveExecutionCoordinator } from '../services/live-execution-coordinator.js';
import { FileLiveReleaseAuthority } from '../services/file-live-release-authority.js';
import { DeferredStoragePipeline } from '../services/deferred-storage-pipeline.js';
import { buildMemoryDashboard } from '../services/memory-dashboard-service.js';
import { ChromaMemoryHub } from '../services/chroma-memory-hub.js';
import { MarketStateMemoryPredictor } from '../services/market-state-memory-predictor.js';
import { StructuralAnalyticsAdvisor } from '../services/structural-analytics-advisor.js';
import {
  analyzeInstitutionalMarketStructure,
  type MarketStructureAnalysis,
} from '../services/institutional-market-structure.js';
import type { RawCandle } from '../services/market-pattern-advisor.js';
import {
  initRedis,
  publishChromaPatternSnapshot,
  publishPreviewIntent,
  storeLiveExecutionPreview,
  getCachedMarketMidpoint,
} from '../services/redis-context-service.js';
import { StreamingAtrCalculator } from '../services/streaming-atr-calculator.js';
import { StructuralMemoryAdvisor } from '../services/structural-memory-advisor.js';
import { PreAuthCacheManager } from '../services/pre-auth-cache-manager.js';
import { SystemSurveillanceWatchdog } from '../services/system-surveillance-watchdog.js';
import dashboard from '../services/dashboard.js';
import { getLatestAtrAdvisoryWarning } from '../services/dynamic-trailing-stop-engine.js';
import { calculateDurablePatternSignature } from '../services/durable-pattern-signature-service.js';
import { LiveExecutionBridge } from '../services/live-execution-bridge.js';
import {
  buildPointInTimeSnapshot,
  createOpportunityIdentity,
  DurableOpportunityLedger,
  hashOpportunityPayload,
  type OpportunityEventType,
} from '../services/opportunity-ledger.js';
import { OutcomeMemoryIndexer } from '../services/outcome-memory-indexer.js';
import {
  AtomicPolicyCache,
  DEFAULT_ADAPTIVE_VETO_POLICY,
  verifyPublishedPolicyHmac,
} from '../services/adaptive-policy-engine.js';
import { getPublishedAdaptivePolicy } from '../services/redis-context-service.js';
import { AdaptivePolicySynchronizer } from '../services/adaptive-policy-store.js';
import {
  scanMarket,
  rankCandidates,
  SCANNER_STRATEGY_VERSION,
} from '../services/multi-opportunity-scanner.js';
import { DurableScannerLedger } from '../services/scanner-ledger.js';
import {
  AdaptiveChromaAdvicePrecomputer,
  ContextualChromaAdviceCache,
} from '../services/adaptive-chroma-adviser.js';
import {
  deriveUsdConversionRates,
} from '../services/portfolio-exposure-guard.js';
import { ScannerCounterfactualWorker } from '../services/scanner-counterfactual-worker.js';
import { PointInTimeContextStore } from '../services/point-in-time-context-store.js';

type AuthSession = {
  user?: { id?: string };
  userId?: string;
};

type ConnectionCache = {
  at: number;
  connected: boolean;
  detail: string;
};

const CACHE_TTL_MS = 30_000;
const DURABLE_CANDLE_REFRESH_MS = 5 * 60_000;
const DURABLE_CANDLE_REQUEST_DELAY_MS = 2_000;
let connectionCache: ConnectionCache | null = null;
let brokerClient: IBKRClient | null = null;
let durableCandleTimer: NodeJS.Timeout | null = null;
let durableCandleRefreshInFlight = false;
let outcomeMemoryIndexer: OutcomeMemoryIndexer | null = null;
let adaptivePolicySynchronizer: AdaptivePolicySynchronizer | null = null;
let scannerCounterfactualWorker: ScannerCounterfactualWorker | null = null;
const strategyAdvisor = new HighActivityStrategyAdvisor();
const structuralMemoryAdvisor = new StructuralMemoryAdvisor();
const preAuthCacheManager = new PreAuthCacheManager();
const systemSurveillanceWatchdog = new SystemSurveillanceWatchdog(preAuthCacheManager);
const liveExecutionBridge = new LiveExecutionBridge();

export function disconnectBrokerClient(): void {
  if (durableCandleTimer) clearInterval(durableCandleTimer);
  durableCandleTimer = null;
  durableCandleRefreshInFlight = false;
  brokerClient?.disconnect();
  brokerClient = null;
  connectionCache = null;
  systemSurveillanceWatchdog.stop();
  preAuthCacheManager.stop();
  outcomeMemoryIndexer?.stop();
  outcomeMemoryIndexer = null;
  adaptivePolicySynchronizer?.stop();
  scannerCounterfactualWorker?.stop();
  scannerCounterfactualWorker = null;
  adaptivePolicySynchronizer = null;
}

function toNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function parseIbkrHistoricalTimestamp(value: string): number | null {
  if (/^\d{10}$/.test(value)) return Number(value) * 1_000;
  if (/^\d{13}$/.test(value)) return Number(value);
  const match = /^(\d{4})(\d{2})(\d{2})[ -](\d{2}):(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const timestamp = Date.UTC(
    Number(year), Number(month) - 1, Number(day),
    Number(hour), Number(minute), Number(second)
  );
  const parsed = new Date(timestamp);
  if (
    parsed.getUTCFullYear() !== Number(year) ||
    parsed.getUTCMonth() !== Number(month) - 1 ||
    parsed.getUTCDate() !== Number(day) ||
    parsed.getUTCHours() !== Number(hour) ||
    parsed.getUTCMinutes() !== Number(minute) ||
    parsed.getUTCSeconds() !== Number(second)
  ) return null;
  return Number.isSafeInteger(timestamp) ? timestamp : null;
}

async function persistDurableFiveMinuteBars(
  app: App,
  symbol: string,
  bars: readonly IBKRHistoricalBar[]
): Promise<number> {
  const durableBars = bars.flatMap((bar) => {
    const timestampMs = parseIbkrHistoricalTimestamp(bar.timestamp);
    if (
      timestampMs === null ||
      ![bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite) ||
      bar.open <= 0 || bar.high <= 0 || bar.low <= 0 || bar.close <= 0 || bar.volume < 0 ||
      bar.high < Math.max(bar.open, bar.close) ||
      bar.low > Math.min(bar.open, bar.close)
    ) return [];
    return [{
      symbol,
      timestampMs,
      openPrice: String(bar.open),
      highPrice: String(bar.high),
      lowPrice: String(bar.low),
      closePrice: String(bar.close),
      volume: String(bar.volume),
    }];
  });
  if (durableBars.length === 0) return 0;
  await app.db.insert(schema.historicalCandlesDurable)
    .values(durableBars)
    .onConflictDoNothing({
      target: [
        schema.historicalCandlesDurable.symbol,
        schema.historicalCandlesDurable.timestampMs,
      ],
    });
  return durableBars.length;
}

async function recalculateDurablePatternSignature(app: App, symbol: string): Promise<void> {
  const rows = await app.db
    .select({
      timestampMs: schema.historicalCandlesDurable.timestampMs,
      open: schema.historicalCandlesDurable.openPrice,
      high: schema.historicalCandlesDurable.highPrice,
      low: schema.historicalCandlesDurable.lowPrice,
      close: schema.historicalCandlesDurable.closePrice,
    })
    .from(schema.historicalCandlesDurable)
    .where(eq(schema.historicalCandlesDurable.symbol, symbol))
    .orderBy(desc(schema.historicalCandlesDurable.timestampMs))
    .limit(10);
  const result = calculateDurablePatternSignature(rows.reverse().map((row) => ({
    timestampMs: row.timestampMs,
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
  })));
  if (!result) return;
  await app.db.insert(schema.durablePatternSignatures).values({
    symbol,
    throughTimestampMs: result.throughTimestampMs,
    candleCount: result.candleCount,
    signature: result.signature,
    regime: result.regime,
  }).onConflictDoUpdate({
    target: [
      schema.durablePatternSignatures.symbol,
      schema.durablePatternSignatures.throughTimestampMs,
    ],
    set: {
      candleCount: result.candleCount,
      signature: result.signature,
      regime: result.regime,
      calculatedAt: new Date(),
    },
  });
}

async function refreshDurableFiveMinuteCandles(app: App, client: IBKRClient): Promise<void> {
  if (durableCandleRefreshInFlight || !client.status.connected) return;
  durableCandleRefreshInFlight = true;
  try {
    for (const [index, instrument] of DEFAULT_INSTRUMENTS.entries()) {
      try {
        const bars = await client.requestHistoricalData(instrument, '1 D', '5 mins');
        await persistDurableFiveMinuteBars(app, instrument, bars);
        await recalculateDurablePatternSignature(app, instrument);
      } catch (error) {
        dashboard.logExecution(
          `[Durable Candle Storage] ${instrument}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
          'WARN'
        );
      }
      if (index < DEFAULT_INSTRUMENTS.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, DURABLE_CANDLE_REQUEST_DELAY_MS));
      }
    }
  } finally {
    durableCandleRefreshInFlight = false;
  }
}

function startDurableCandleRefresh(app: App, client: IBKRClient): void {
  if (durableCandleTimer) return;
  durableCandleTimer = setInterval(
    () => void refreshDurableFiveMinuteCandles(app, client),
    DURABLE_CANDLE_REFRESH_MS
  );
  durableCandleTimer.unref();
}

function structureToApi(structure: MarketStructureAnalysis) {
  return {
    regime: structure.regime,
    action_bias: structure.actionBias,
    size_scale: structure.sizeScale,
    tp_scale: structure.takeProfitScale,
    sl_scale: structure.stopScale,
    resistance: structure.resistance,
    support: structure.support,
    atr_approx: structure.averageRange,
  };
}

function getSessionUserId(session: AuthSession): string | null {
  const userId = session?.user?.id || session?.userId || null;
  return typeof userId === 'string' && userId.trim() ? userId : null;
}

function getBrokerClient(app: App): IBKRClient {
  if (!brokerClient) {
    const brokerConfig = getIBKRConfig();
    const intentStore = new DurableIntentStore(app.db);
    const protectiveActionStore = new DurableProtectiveActionStore(app.db);
    const intentReconciler = new BrokerIntentReconciler(
      brokerConfig.expectedLiveAccountId ?? '',
      intentStore
    );
    let protectiveActionCoordinator: ProtectiveActionCoordinator | undefined;
    brokerClient = new IBKRClient(brokerConfig, undefined, {
      onAccountDiscovered: async (account) => {
        if (process.env.LAST_IBKR_ACCOUNT_ID === account) return;
        await RuntimeStateManager.update({ LAST_IBKR_ACCOUNT_ID: account });
      },
      onSessionIdentified: async ({ nextValidOrderId, synchronizedAt }) => {
        await RuntimeStateManager.update({
          LAST_KNOWN_NEXT_VALID_ORDER_ID: nextValidOrderId,
          LAST_SESSION_SYNC_TIMESTAMP: synchronizedAt,
        });
      },
      onOrderStatus: async (status) => {
        await intentReconciler.onOrderStatus(status);
        await protectiveActionCoordinator?.onOrderStatus(status);
      },
      onExecution: async (execution) => {
        if (!execution.executionId) return;
        const now = new Date();
        try {
          await app.db
            .insert(schema.brokerExecutions)
            .values({
              executionId: execution.executionId,
              orderId: execution.orderId,
              permanentId: execution.permanentId === null
                ? null
                : String(execution.permanentId),
              account: execution.account,
              instrument: execution.instrument,
              side: execution.side,
              quantity: execution.quantity,
              price: execution.price,
              liquidation: execution.liquidation,
              brokerExecutedAt: execution.executedAt,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: schema.brokerExecutions.executionId,
              set: {
                quantity: execution.quantity,
                price: execution.price,
                liquidation: execution.liquidation,
                brokerExecutedAt: execution.executedAt,
                updatedAt: now,
              },
            });
          if (execution.orderId !== null) {
            const intent = await intentStore.findByBrokerOrderId(
              brokerConfig.expectedLiveAccountId ?? '',
              execution.orderId
            );
            if (intent) await protectiveActionStore.recordEntryExecution(intent, execution, now);
          }
        } catch (error) {
          DeferredStoragePipeline.deferHistoricalRecord(
            execution.permanentId ?? execution.orderId ?? Date.now(),
            execution.instrument,
            {
              executionId: execution.executionId,
              orderId: execution.orderId,
              quantity: execution.quantity,
              price: execution.price,
              side: execution.side,
              brokerExecutedAt: execution.executedAt,
            },
            'TRADE_HISTORY'
          );
          throw error;
        }
      },
      onCommission: async (commission) => {
        if (!commission.executionId) return;
        try {
          await app.db
            .update(schema.brokerExecutions)
            .set({
              commission: commission.commission,
              commissionCurrency: commission.currency,
              realizedPnl: commission.realizedPnl,
              updatedAt: new Date(),
            })
            .where(eq(schema.brokerExecutions.executionId, commission.executionId));
          await protectiveActionStore.recordRealizedOutcome(commission);
        } catch (error) {
          DeferredStoragePipeline.deferHistoricalRecord(
            Date.now(),
            'UNKNOWN',
            {
              executionId: commission.executionId,
              commission: commission.commission,
              commissionCurrency: commission.currency,
              realizedPnl: commission.realizedPnl,
            },
            'EXECUTION_METRICS'
          );
          throw error;
        }
      },
      onError: async (error) => {
        try {
          await app.db.insert(schema.brokerErrorLog).values({
            requestId: error.requestId >= 0 ? error.requestId : null,
            errorCode: error.code,
            errorMessage: error.message,
          });
        } catch (persistenceError) {
          DeferredStoragePipeline.deferHistoricalRecord(
            error.requestId >= 0 ? error.requestId : Date.now(),
            'UNKNOWN',
            {
              errorCode: error.code,
              errorMessage: error.message,
            },
            'ERROR_LOG'
          );
          throw persistenceError;
        }
      },
      onStrategyHydrated: async ({ pair, oneHourBars, fiveMinuteBars }) => {
        const symbol = pair.replace('/', '');
        await persistDurableFiveMinuteBars(app, symbol, fiveMinuteBars);
        await recalculateDurablePatternSignature(app, symbol);
        await publishChromaPatternSnapshot({
          pair,
          oneHourCloses: oneHourBars.map((bar) => bar.close),
          fiveMinuteCandles: fiveMinuteBars,
          observedAt: Date.now(),
        });
      },
      onHydrationComplete: () => {
        if (brokerClient) startDurableCandleRefresh(app, brokerClient);
      },
    });
    protectiveActionCoordinator = new ProtectiveActionCoordinator(
      protectiveActionStore,
      brokerClient
    );
  }
  return brokerClient;
}

function requiredPositiveLimit(name: string): number {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be configured as a positive number`);
  }
  return value;
}

function createLiveExecutionCoordinator(app: App): LiveExecutionCoordinator {
  return new LiveExecutionCoordinator(
    new TradingEnvironmentManager(app.db),
    new DurableIntentStore(app.db),
    new DurableOpportunityLedger(app.db),
    getBrokerClient(app),
    getIBKRConfig(),
    new FileLiveReleaseAuthority(process.env.LIVE_RELEASE_CAPABILITY_FILE),
    {
      maxOrderNotionalUsd: requiredPositiveLimit('LIVE_MAX_ORDER_NOTIONAL_USD'),
      maxPositionNotionalUsd: requiredPositiveLimit('LIVE_MAX_POSITION_NOTIONAL_USD'),
      maxDailyLossUsd: requiredPositiveLimit('LIVE_MAX_DAILY_LOSS_USD'),
      maxOpenOrders: requiredPositiveLimit('LIVE_MAX_OPEN_ORDERS'),
    }
  );
}

export function hasIntentTransferCapability(
  candidate: unknown,
  configuredToken = process.env.INTENT_OWNERSHIP_TRANSFER_TOKEN
): boolean {
  const expected = configuredToken?.trim();
  if (!expected || typeof candidate !== 'string') return false;
  const actualBuffer = Buffer.from(candidate);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer);
}

export async function triggerReservedLiveIntent(
  app: App,
  intentId: string
): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    .test(intentId)) {
    throw new Error('RESERVED_INTENT_ID_INVALID');
  }
  await createLiveExecutionCoordinator(app).triggerReservedIntent(intentId);
}

async function checkBrokerConnected(app: App): Promise<ConnectionCache> {
  if (connectionCache && Date.now() - connectionCache.at < CACHE_TTL_MS) {
    if (!connectionCache.connected || brokerClient?.status.connected) {
      return connectionCache;
    }
    connectionCache = null;
  }

  try {
    const client = getBrokerClient(app);
    await client.connect();

    connectionCache = {
      at: Date.now(),
      connected: true,
      detail: client.status.detail,
    };
    return connectionCache;
  } catch (error) {
    connectionCache = {
      at: Date.now(),
      connected: false,
      detail: error instanceof Error ? error.message : String(error),
    };
    return connectionCache;
  }
}

function mapInstrumentToPair(instrument: string, rank: number) {
  return {
    instrument,
    display_name: instrument.replace('_', '/'),
    asset_class: 'forex' as const,
    activity_score: Math.max(100 - rank, 1),
    spread_pips: 1.2,
    combined_score: Math.max(100 - rank, 1),
    rank,
  };
}

function ibkrPending(feature: string) {
  return {
    status: 'pending_ibkr_implementation' as const,
    provider: 'Interactive Brokers',
    reminder: `TODO(IBKR): Replace this placeholder with ${feature}.`,
  };
}

function normalizeOffset(raw: unknown): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function normalizeLimit(raw: unknown): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) return 50;
  return Math.min(parsed, 500);
}

function normalizeStatus(raw: unknown): 'open' | 'closed' | 'cancelled' | null {
  if (typeof raw !== 'string') return null;
  const status = raw.trim().toLowerCase();
  if (status === 'open' || status === 'closed' || status === 'cancelled') {
    return status;
  }
  return null;
}

function tradeToApiRow(trade: typeof schema.trades.$inferSelect) {
  return {
    id: trade.id,
    instrument: trade.instrument,
    direction: trade.direction,
    units: trade.units,
    entry_price: trade.entryPrice,
    current_price: trade.currentPrice,
    exit_price: null,
    pnl: trade.pnl,
    status: trade.status,
    opened_at: trade.openedAt,
    closed_at: trade.closedAt,
  };
}

export async function registerBrokerRoutes(app: App): Promise<void> {
  await preAuthCacheManager.start();
  systemSurveillanceWatchdog.start();
  const requireAuth = app.requireAuth();
  const opportunityLedger = new DurableOpportunityLedger(app.db);
  const scannerLedger = new DurableScannerLedger(app.db);
  const adaptivePolicyCache = new AtomicPolicyCache();
  const adaptiveChromaAdviceCache = new ContextualChromaAdviceCache();
  const marketStateMemoryPredictor = new MarketStateMemoryPredictor(new ChromaMemoryHub());
  const pointInTimeContext = new PointInTimeContextStore(app.db);
  const adaptiveChromaPrecomputer = new AdaptiveChromaAdvicePrecomputer(
    new ChromaMemoryHub(),
    adaptiveChromaAdviceCache
  );
  const policySigningSecret = process.env.ADAPTIVE_POLICY_HMAC_SECRET?.trim();
  if (policySigningSecret) {
    adaptivePolicySynchronizer = new AdaptivePolicySynchronizer(
      adaptivePolicyCache,
      () => getPublishedAdaptivePolicy('BACKTEST'),
      (policy) => verifyPublishedPolicyHmac(policy, policySigningSecret)
    );
    await adaptivePolicySynchronizer.refresh();
    adaptivePolicySynchronizer.start();
  }
  outcomeMemoryIndexer = new OutcomeMemoryIndexer(app.db, strategyAdvisor);
  outcomeMemoryIndexer.start();
  if (process.env.SCANNER_OUTCOME_WORKER_ENABLED === 'true') {
    scannerCounterfactualWorker = new ScannerCounterfactualWorker(app.db);
    scannerCounterfactualWorker.start();
  }
  if (getIBKRConfig().marketDataEnabled) {
    const status = await checkBrokerConnected(app);
    if (!status.connected) {
      dashboard.logExecution(
        `[IBKR] Startup connection unavailable: ${status.detail}`,
        'WARN'
      );
    }
  }

  const requireSession = async (request: FastifyRequest, reply: FastifyReply) => {
    const session = (await requireAuth(request, reply)) as AuthSession | null;
    if (!session) return null;
    return session;
  };

  app.fastify.get('/api/broker/credentials', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const status = await checkBrokerConnected(app);
    const config = getIBKRConfig();
    const runtimeState = await new TradingEnvironmentManager(app.db).getState();
    return reply.send({
      connected: status.connected,
      detail: status.detail,
      broker: 'Interactive Brokers',
      environment: runtimeState.environment,
      expectedAccountClass: config.expectedAccountClass,
      expectedLiveAccountId: config.expectedLiveAccountId,
      executionMode: runtimeState.environment,
      backtestEnabled: runtimeState.environment === 'BACKTEST',
      liveTradingEnabled: config.tradingEnabled,
    });
  });

  app.fastify.get('/api/gateway-health', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const broker = getBrokerClient(app).getRuntimeSnapshot();
    const hydrationComplete = broker.connected &&
      broker.hydratedInstrumentCount === broker.totalInstrumentCount;

    return reply.send({
      nodeIdentifier: 'samsonmutuafx',
      timestamp: new Date().toISOString(),
      brokerInfrastructure: {
        socketStatus: broker.connected ? 'CONNECTED' : 'DISCONNECTED',
        detail: broker.detail,
        targetZoneHub: 'Secaucus, New Jersey (NY4)',
        activeWalletId: broker.account.account || 'NOT_LOADED_BLANK',
        netLiquidationCashUsd: broker.account.balance,
      },
      memoryStatePipelines: {
        isHydrated: hydrationComplete,
        hydrationState: hydrationComplete
          ? 'COMPLETED_FULLY_ARMED'
          : broker.pendingHydrationRequestCount > 0
            ? `IN_PROGRESS_QUEUED_${broker.pendingHydrationRequestCount}_REQUESTS`
            : 'PENDING_BARRIER_SYNC',
        hydratedInstrumentCount: broker.hydratedInstrumentCount,
        totalInstrumentCount: broker.totalInstrumentCount,
        redisCacheStatus: (await initRedis()) ? 'READY' : 'UNAVAILABLE',
        transientBufferLogs: DeferredStoragePipeline.getDeferredQueueSnapshot().length,
      },
      executionReadiness: {
        nextValidOrderIdSynchronized: broker.nextValidOrderId !== null,
        nextValidOrderId: broker.nextValidOrderId,
        trackedOrderCount: broker.trackedOrderCount,
        submissionImplemented: true,
        liveTradingEnabled: false,
      },
      architectureGuardrails: {
        oneMinuteRequestsBlocked: true,
        postgresWritesDeferred: true,
        orderTransmissionDisabled: true,
        antiLooseningRuleEnforced: true,
      },
    });
  });

  app.fastify.post('/api/internal/intent-ownership/adopt', async (request, reply) => {
    const capability = request.headers['x-intent-ownership-transfer-token'];
    if (!hasIntentTransferCapability(capability)) {
      return reply.status(404).send({ error: 'Not found' });
    }
    const body = request.body as {
      accountId?: unknown;
      confirmation?: unknown;
      instrument?: unknown;
    };
    const config = getIBKRConfig();
    if (
      body?.accountId !== config.expectedLiveAccountId ||
      body?.confirmation !== 'ADOPT LEGACY NONTERMINAL INTENTS' ||
      typeof body?.instrument !== 'string' ||
      !body.instrument.trim()
    ) {
      return reply.status(400).send({ error: 'Exact account, instrument, and confirmation are required' });
    }
    const adoptedCount = await createLiveExecutionCoordinator(app)
      .adoptLegacyIntentOwnership(body.instrument.trim());
    return reply.send({
      accountId: config.expectedLiveAccountId,
      adoptedCount,
      executionOwnerId: 'LIVE_EXECUTION_COORDINATOR',
    });
  });

  app.fastify.get('/api/broker/account', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const status = await checkBrokerConnected(app);
    if (!status.connected) {
      return reply.status(503).send({
        error: 'Broker connection unavailable',
        code: 'BROKER_NOT_CONFIGURED',
        detail: status.detail,
      });
    }

    const account = getBrokerClient(app).getAccountSnapshot();

    return reply.send({
      balance: account.balance,
      unrealized_pnl: account.unrealizedPnl,
      realized_pnl: account.realizedPnl,
      open_trade_count: account.openTradeCount,
      margin_used: account.marginUsed,
      margin_available: account.marginAvailable,
    });
  });

  app.fastify.get('/api/broker/prices', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const status = await checkBrokerConnected(app);
    if (!status.connected) {
      return reply.status(503).send({
        error: 'Broker connection unavailable',
        code: 'BROKER_NOT_CONFIGURED',
        detail: status.detail,
      });
    }

    return reply.send({ prices: getBrokerClient(app).getPrices() });
  });

  app.fastify.get('/api/broker/instruments', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const status = await checkBrokerConnected(app);
    if (!status.connected) {
      return reply.status(503).send({
        error: 'Broker connection unavailable',
        code: 'BROKER_NOT_CONFIGURED',
        detail: status.detail,
      });
    }

    const topPairs = DEFAULT_INSTRUMENTS.map((instrument, index) =>
      mapInstrumentToPair(instrument, index + 1)
    );

    return reply.send({
      top_pairs: topPairs,
      scanned_count: topPairs.length,
      selected_at: new Date().toISOString(),
    });
  });

  app.fastify.post('/api/trading/scanner/opportunities', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const body = request.body as { maxCandidates?: unknown; excludePairs?: unknown };
    const maxCandidates = body?.maxCandidates === undefined ? 8 : Number(body.maxCandidates);
    if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 50) {
      return reply.status(400).send({ error: 'maxCandidates must be an integer from 1 to 50' });
    }
    if (body?.excludePairs !== undefined && !Array.isArray(body.excludePairs)) {
      return reply.status(400).send({ error: 'excludePairs must be an array' });
    }
    const excluded = new Set((body.excludePairs as unknown[] | undefined ?? []).flatMap((value) =>
      typeof value === 'string' ? [value.toUpperCase().replace(/[^A-Z]/g, '')] : []
    ));
    const connection = await checkBrokerConnected(app);
    if (!connection.connected) {
      return reply.status(503).send({ error: 'Broker market data unavailable', detail: connection.detail });
    }
    const startedAt = Date.now();
    const runtimeState = await new TradingEnvironmentManager(app.db).getState();
    const client = getBrokerClient(app);
    const marketSnapshots = client.getStrategyMarketSnapshots()
      .filter((snapshot) => !excluded.has(snapshot.instrument));
    if (marketSnapshots.length === 0) {
      return reply.status(503).send({ error: 'Completed strategy hydration and live quotes are required' });
    }
    const ranked = [];
    for (const market of marketSnapshots) {
      if (startedAt - market.quoteUpdatedAtMs > 2_000) continue;
      const receivedAt = new Date();
      const contextEnabled = process.env.POINT_IN_TIME_CONTEXT_ENABLED === 'true';
      const pairCurrencies = [market.instrument.slice(0, 3), market.instrument.slice(3)];
      const currencyMacroStates = contextEnabled
        ? await pointInTimeContext.getCurrencyStatesAsOf(pairCurrencies, receivedAt)
        : undefined;
      const newsContext = contextEnabled
        ? await pointInTimeContext.getNewsContextAsOf(market.pair, receivedAt)
        : undefined;
      const result = scanMarket({
        pair: market.pair,
        oneHourCloses: market.oneHourCloses,
        fiveMinuteCandles: market.fiveMinuteCandles,
        bid: market.bid,
        ask: market.ask,
        marketEventTime: new Date(market.quoteUpdatedAtMs),
        receivedAt,
        calculatedAt: new Date(),
        ...(currencyMacroStates ? { currencyMacroStates } : {}),
        ...(newsContext ? { newsContext } : {}),
      }, {
        resolvePolicy: (setupType, snapshot) => adaptivePolicyCache.resolve({
          setupType,
          pair: snapshot.pair,
          pairGroup: 'GLOBAL',
          volatilityRegime: snapshot.volatilityRegime,
          session: snapshot.session,
        }),
        resolveChromaAdvice: (setupType, side, snapshot) =>
          adaptiveChromaAdviceCache.get({
            pair: snapshot.pair,
            setupType,
            side,
            trendScoreBand: snapshot.trendEvidence.regime,
            hourlyTrendDirection: snapshot.macroDirection,
            volatilityRegime: snapshot.volatilityRegime,
            structureRegime: snapshot.structure.regime,
            session: snapshot.session,
            featureVersion: snapshot.featureVersion,
            strategyVersion: SCANNER_STRATEGY_VERSION,
          }),
      });
      const predictions = new Map((await Promise.all(result.candidates.map(async (candidate) => {
        try {
          return [candidate.candidateId, await marketStateMemoryPredictor.assess(result.snapshot, candidate)] as const;
        } catch (error) {
          dashboard.logExecution(
            `[Market Memory] Shadow prediction unavailable for ${candidate.pair}: ${error instanceof Error ? error.message : String(error)}`,
            'WARN'
          );
          return null;
        }
      }))).filter((entry): entry is readonly [string, Awaited<ReturnType<typeof marketStateMemoryPredictor.assess>>] => entry !== null));
      const predictionMode = process.env.MARKET_STATE_MEMORY_READ_MODE === 'ACTIVE' ? 'ACTIVE' : 'SHADOW';
      const predictedRanking = rankCandidates(result.candidates, {}, predictions, predictionMode);
      await scannerLedger.persistScan(
        result.snapshot,
        predictedRanking,
        predictionMode,
        runtimeState.environment
      );
      for (const entry of predictedRanking) {
        const locked = await scannerLedger.tryLock(entry);
        ranked.push({ ...entry, locked });
      }
      const firstRelaxationCandidates = result.candidates.filter((candidate) =>
        candidate.setupType === 'TREND_PULLBACK' ||
        candidate.setupType === 'FAILED_BREAKOUT_FADE'
      );
      void Promise.all(firstRelaxationCandidates.map((candidate) => {
        const learnedPolicy = adaptivePolicyCache.resolve({
          setupType: candidate.setupType,
          pair: candidate.pair,
          pairGroup: 'GLOBAL',
          volatilityRegime: result.snapshot.volatilityRegime,
          session: result.snapshot.session,
        });
        return adaptiveChromaPrecomputer.refresh({
          snapshot: result.snapshot,
          candidate,
          policy: learnedPolicy?.chromaPolicy ?? DEFAULT_ADAPTIVE_VETO_POLICY,
        });
      })).catch((error) => {
        dashboard.logExecution(
          `[Adaptive Chroma] Scanner advice refresh failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
          'WARN'
        );
      });
    }
    ranked.sort((left, right) => right.finalScore - left.finalScore ||
      left.candidate.candidateId.localeCompare(right.candidate.candidateId));
    return reply.send({
      mode: runtimeState.environment,
      scannerTransmitsOrders: false,
      scannedAt: new Date().toISOString(),
      scanDurationMs: Date.now() - startedAt,
      scannedPairCount: marketSnapshots.length,
      activePolicyId: adaptivePolicyCache.getPublishedPolicy()?.policyId ?? null,
      candidates: ranked.slice(0, maxCandidates),
    });
  });

  app.fastify.get('/api/broker/daily-movers', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const status = await checkBrokerConnected(app);
    if (!status.connected) {
      return reply.status(503).send({
        error: 'Broker connection unavailable',
        code: 'BROKER_NOT_CONFIGURED',
        detail: status.detail,
      });
    }

    return reply.send({
      gainers: [],
      losers: [],
      ...ibkrPending('IBKR market scanner data'),
    });
  });

  app.fastify.get('/api/trading/status', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    return reply.send({
      is_running: false,
      ...ibkrPending('a new IBKR-native strategy lifecycle'),
    });
  });

  app.fastify.post('/api/trading/start', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    return reply.status(501).send({
      started: false,
      running: false,
      ...ibkrPending('a new IBKR-native entry, exit, and risk model'),
    });
  });

  app.fastify.post('/api/trading/stop', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    return reply.status(501).send({
      stopped: false,
      running: false,
      ...ibkrPending('a new IBKR-native strategy lifecycle'),
    });
  });

  app.fastify.post('/api/trading/close-all', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    return reply.status(501).send({
      closed: false,
      code: 'IBKR_FUNCTION_PENDING',
      ...ibkrPending('IBKR position liquidation and confirmed execution reconciliation'),
    });
  });

  app.fastify.get('/api/trading/analytics/chroma', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    return reply.status(501).send({
      ...ibkrPending('a new IBKR-native strategy analytics model'),
    });
  });

  app.fastify.get('/api/trading/memory', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const outcomes = await app.db
      .select({ realizedPnl: schema.brokerExecutions.realizedPnl })
      .from(schema.brokerExecutions)
      .where(sql`${schema.brokerExecutions.realizedPnl} is not null`);

    const runtimeState = await new TradingEnvironmentManager(app.db).getState();
    return reply.send(buildMemoryDashboard({
      realizedOutcomes: outcomes.map(({ realizedPnl }) => realizedPnl),
      deferredOutcomes: StructuralAnalyticsAdvisor.getDeferredTradeOutcomes(),
      chromaEnabled: new ChromaMemoryHub().enabled,
      mode: runtimeState.environment,
    }));
  });

  app.fastify.get('/api/telemetry', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const scorecard = StructuralAnalyticsAdvisor.calculateReconciledAccuracy();
    const runtimeState = await new TradingEnvironmentManager(app.db).getState();
    const config = StructuralAnalyticsAdvisor.queryActiveConfigurationState(
      new ChromaMemoryHub().enabled
    );
    return reply.send({
      status: 'ENGINE_ONLINE',
      mode: runtimeState.environment,
      timestamp: new Date().toISOString(),
      telemetry: {
        sampleSize: scorecard.sampleSize,
        reconciledAccuracy: scorecard.reconciledAccuracyPercentage,
        profitFactor: scorecard.profitFactorRatio,
        totalGrossPips: scorecard.totalGrossPipsGained,
        bufferedLogsCount: DeferredStoragePipeline.getDeferredQueueSnapshot().length,
        preAuthSurveillance: systemSurveillanceWatchdog.getSnapshot(),
      },
      advisoryAlerts: {
        volatilityWarning: getLatestAtrAdvisoryWarning(),
        precisionStatus: config.precisionStatus,
      },
      configuration: {
        vectorSpace: config.vectorSpace,
        macroFilter: config.macroIndicatorFilter,
        microTrigger: config.microTriggerTimeframe,
      },
    });
  });

  app.fastify.post('/api/trading/advisor/evaluate', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const body = request.body as {
      pair?: unknown;
      oneHourCloses?: unknown;
      fiveMinuteCloses?: unknown;
      rawCandles?: unknown;
    };
    if (
      typeof body?.pair !== 'string' ||
      !Array.isArray(body.oneHourCloses) ||
      !Array.isArray(body.fiveMinuteCloses) ||
      !Array.isArray(body.rawCandles)
    ) {
      return reply.status(400).send({ error: 'Pair and candle arrays are required' });
    }

    try {
      const identity = createOpportunityIdentity();
      await opportunityLedger.appendEvent({
        eventType: 'CANDIDATE_GENERATED',
        identity,
        payload: { pair: body.pair, source: 'DIRECT_STRATEGY_EVALUATION' },
      });
      const decision = await strategyAdvisor.evaluate({
        pair: body.pair,
        oneHourCloses: body.oneHourCloses.map(Number),
        fiveMinuteCloses: body.fiveMinuteCloses.map(Number),
        rawCandles: body.rawCandles as RawCandle[],
      });
      const noSignal = ['INSUFFICIENT_DATA', 'NO_TREND_ALIGNMENT', 'NO_PATTERN_ALIGNMENT']
        .includes(decision.status);
      await opportunityLedger.appendEvent({
        eventType: noSignal
          ? 'NO_SIGNAL'
          : decision.status === 'BLOCKED_BY_HISTORY'
            ? 'CHROMA_VETO'
            : 'CHROMA_NEUTRAL',
        identity,
        payload: {
          status: decision.status,
          direction: decision.direction,
          regime: decision.regime,
          trainedSampleSize: decision.trainedSampleSize,
        },
      });
      return reply.send({
        ...decision,
        candidateId: identity.candidateId,
        signalId: identity.signalId,
      });
    } catch (error) {
      return reply.status(400).send({
        error: error instanceof Error ? error.message : String(error),
      });
    }

  });

  app.fastify.post('/api/trading/advisor/market-structure', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const body = request.body as { pair?: unknown; candles?: unknown };
    if (typeof body?.pair !== 'string' || !Array.isArray(body.candles)) {
      return reply.status(400).send({ error: 'Pair and chronological candles are required' });
    }
    const compactPair = body.pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
    if (!/^[A-Z]{6}$/.test(compactPair)) {
      return reply.status(400).send({ error: 'A valid six-letter FX pair is required' });
    }
    const structure = await structuralMemoryAdvisor.analyze(
      body.pair,
      body.candles as RawCandle[]
    );
    if (structure.regime === 'INSUFFICIENT_DEPTH') {
      return reply.status(400).send({ error: 'At least 15 chronological candles are required' });
    }
    if (structure.regime === 'INVALID_OHLC_DATA') {
      return reply.status(422).send({ error: 'OHLC integrity validation failed' });
    }
    return reply.send({
      pair: `${compactPair.slice(0, 3)}/${compactPair.slice(3)}`,
      ...structureToApi(structure),
      chroma_doc_id: structure.chromaDocumentId,
    });
  });

  app.fastify.post('/api/trading/advisor/execution-preview', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const runtimeState = await new TradingEnvironmentManager(app.db).getState();
    if (runtimeState.environment !== 'BACKTEST') {
      return reply.status(409).send({
        error: 'Client-supplied execution previews are unavailable in LIVE; use durable scanner intent ownership',
      });
    }

    const body = request.body as {
      candidateId?: unknown;
      pair?: unknown;
      action?: unknown;
      targetEntryPrice?: unknown;
      oneHourCloses?: unknown;
      fiveMinuteCandles?: unknown;
      liveEquityUsd?: unknown;
      clientRequestId?: unknown;
    };
    if (
      typeof body?.candidateId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.candidateId) ||
      typeof body?.pair !== 'string' ||
      (body.action !== 'BUY' && body.action !== 'SELL') ||
      !Array.isArray(body.oneHourCloses) ||
      !Array.isArray(body.fiveMinuteCandles)
    ) {
      return reply.status(400).send({
        error: 'Locked candidate, pair, action, hourly closes, and five-minute candles are required',
      });
    }

    const targetEntryPrice = Number(body.targetEntryPrice);
    const requestedBacktestEquityUsd = Number(body.liveEquityUsd);
    const rawCandles = body.fiveMinuteCandles as RawCandle[];
    if (
      !Number.isFinite(targetEntryPrice) || targetEntryPrice <= 0 ||
      !Number.isFinite(requestedBacktestEquityUsd) || requestedBacktestEquityUsd <= 0
    ) {
      return reply.status(400).send({
        error: 'Positive target price and BACKTEST equity are required',
      });
    }
    const lockedCandidate = await scannerLedger.getLockedCandidateRisk(body.candidateId);
    if (!lockedCandidate) {
      return reply.status(409).send({ error: 'Candidate is not currently locked for execution review' });
    }
    const requestedPair = body.pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
    const candidatePair = lockedCandidate.pair.toUpperCase().replace(/[^A-Z]/g, '');
    if (requestedPair !== candidatePair || body.action !== lockedCandidate.side) {
      return reply.status(409).send({ error: 'Candidate pair or side does not match the review request' });
    }
    if (lockedCandidate.recommendedRiskMultiplier === 0) {
      return reply.status(409).send({ error: 'Candidate has no approved new-entry risk' });
    }
    const identity = Object.freeze({
      ...createOpportunityIdentity(),
      candidateId: lockedCandidate.candidateId,
    });
    const requestReceivedAt = new Date();
    await opportunityLedger.appendEvent({
      eventType: 'CANDIDATE_GENERATED',
      identity,
      occurredAt: requestReceivedAt,
      payload: {
        pair: body.pair,
        side: body.action,
        targetEntryPrice,
      },
    });
    try {
      const connection = await checkBrokerConnected(app);
      if (!connection.connected) {
        await opportunityLedger.appendEvent({
          eventType: 'ACCOUNT_HEALTH_VETO',
          identity,
          payload: { reason: 'BROKER_MARKET_DATA_UNAVAILABLE', detail: connection.detail },
        });
        return reply.status(503).send({
          error: 'Broker market data unavailable',
          detail: connection.detail,
        });
      }
      const compactPair = body.pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
      const client = getBrokerClient(app);
      const quote = client.getPrices()
        .find((price) => price.instrument === compactPair);
      if (!quote) {
        await opportunityLedger.appendEvent({
          eventType: 'ACCOUNT_HEALTH_VETO',
          identity,
          payload: { reason: 'CURRENT_IBKR_QUOTE_UNAVAILABLE' },
        });
        return reply.status(503).send({ error: 'Current IBKR quote unavailable' });
      }
      const pipSize = compactPair.endsWith('JPY') ? 0.01 : 0.0001;
      const liveEquityUsd = requestedBacktestEquityUsd;
      const currentSpreadPips = (quote.ask - quote.bid) / pipSize;
      const atrCalculator = new StreamingAtrCalculator(14);
      let atrValue: number | null = null;
      for (const candle of rawCandles) {
        atrValue = atrCalculator.update(body.pair, candle);
      }
      const structure = analyzeInstitutionalMarketStructure(rawCandles);
      const snapshot = buildPointInTimeSnapshot({
        identity,
        pair: body.pair,
        side: body.action,
        marketEventTime: requestReceivedAt,
        receivedAt: requestReceivedAt,
        decisionTime: new Date(),
        bid: quote.bid,
        ask: quote.ask,
        spreadPips: currentSpreadPips,
        atrPips: atrValue === null ? 0 : atrValue / pipSize,
        structureRegime: structure.regime,
        oneHourCloses: body.oneHourCloses.map(Number),
        fiveMinuteCandles: rawCandles,
      });
      await opportunityLedger.saveSnapshot(snapshot);
      void publishChromaPatternSnapshot({
        pair: body.pair,
        oneHourCloses: body.oneHourCloses.map(Number),
        fiveMinuteCandles: rawCandles,
        observedAt: Date.now(),
      });
      const preAuth = preAuthCacheManager.getSecurityClearance(
        body.pair,
        body.action,
        currentSpreadPips
      );
      if (preAuth.safe === false) {
        const unavailable = preAuth.reason === 'SYMBOL_NOT_PROVISIONED_IN_CACHE' ||
          preAuth.reason === 'CHROMA_PRE_AUTH_STATE_STALE';
        await opportunityLedger.appendEvent({
          eventType: unavailable ? 'CHROMA_ABSTENTION' : 'CHROMA_VETO',
          identity,
          snapshotPersisted: true,
          payload: { reason: preAuth.reason },
        });
        dashboard.logExecution(
          `[Live Review] ${body.pair} blocked by pre-authorization: ${preAuth.reason}`,
          'ALERT'
        );
        return reply.send({
          mode: 'BACKTEST',
          preview: {
            status: 'CHROMA_PRE_AUTH_BLOCKED',
            pair: body.pair,
            action: body.action,
            reason: preAuth.reason,
            legs: [],
          },
        });
      }
      const adverseSlippagePips = calculateAdverseSlippagePips({
        pair: body.pair,
        action: body.action as PreviewAction,
        targetEntryPrice,
        liveBid: quote.bid,
        liveAsk: quote.ask,
      });
      if (adverseSlippagePips > 0.5) {
        await opportunityLedger.appendEvent({
          eventType: 'RISK_VETO',
          identity,
          snapshotPersisted: true,
          payload: { reason: 'ADVERSE_SLIPPAGE', adverseSlippagePips },
        });
        dashboard.logExecution(
          `[Live Review] ${body.pair} blocked at ${adverseSlippagePips.toFixed(2)} pips adverse slippage`,
          'ALERT'
        );
        return reply.send({
          mode: 'BACKTEST',
          preview: {
            status: 'SLIPPAGE_BLOCKED',
            pair: body.pair,
            action: body.action,
            adverseSlippagePips,
            legs: [],
          },
        });
      }

      if (atrValue === null) {
        await opportunityLedger.appendEvent({
          eventType: 'RISK_VETO',
          identity,
          snapshotPersisted: true,
          payload: { reason: 'INSUFFICIENT_ATR_DEPTH' },
        });
        return reply.status(422).send({ error: 'At least 15 valid five-minute candles are required' });
      }
      if (structure.regime === 'INVALID_OHLC_DATA') {
        await opportunityLedger.appendEvent({
          eventType: 'RISK_VETO',
          identity,
          snapshotPersisted: true,
          payload: { reason: 'INVALID_OHLC_DATA' },
        });
        return reply.status(422).send({ error: 'OHLC integrity validation failed' });
      }

      const advisorDecision = preAuth.state.decision;
      const cachedPairMidpoints = Object.fromEntries((await Promise.all(DEFAULT_INSTRUMENTS.map(async (pair) => [
        pair,
        await getCachedMarketMidpoint(pair),
      ] as const))).flatMap(([pair, midpoint]) => midpoint === null ? [] : [[pair, midpoint]]));
      cachedPairMidpoints[compactPair] = (quote.bid + quote.ask) / 2;
      const usdRates = deriveUsdConversionRates(cachedPairMidpoints);
      const quoteCurrencyUsdRate = usdRates.get(compactPair.slice(3));
      if (!quoteCurrencyUsdRate) {
        return reply.status(503).send({ error: 'Server-owned USD pip conversion is unavailable' });
      }
      const pipValuePerStandardLotUsd = pipSize * 100_000 * quoteCurrencyUsdRate;
      const previewInput = {
        pair: body.pair,
        action: body.action as PreviewAction,
        targetEntryPrice,
        atrValue,
        liveBid: quote.bid,
        liveAsk: quote.ask,
        liveEquityUsd,
        liveRiskMultiplier: lockedCandidate.recommendedRiskMultiplier,
        portfolioExposureMultiplier: 1,
        pipValuePerStandardLotUsd,
        advisorDecision,
        structure,
      };
      const unrestrictedPreview = createExecutionPreview(previewInput);
      const preview = unrestrictedPreview;
      const previewId = randomUUID();
      const adviceId = randomUUID();
      const intentId = randomUUID();
      const clientRequestId = typeof body.clientRequestId === 'string' && body.clientRequestId.trim()
        ? body.clientRequestId.trim()
        : randomUUID();
      if (preview.status === 'READY_FOR_LIVE_REVIEW') {
        await liveExecutionBridge.process({
          previewId,
          clientRequestId,
          intentId,
          accountId: getIBKRConfig().expectedLiveAccountId || 'BACKTEST_UNBOUND',
          preview,
          lineage: identity,
        }, async (intent) => {
          const stopLoss = intent.side === 'BUY'
            ? intent.requestedPrice - intent.exitPlan.trailingAmount
            : intent.requestedPrice + intent.exitPlan.trailingAmount;
          await app.db.insert(schema.vetoCandidateSnapshots).values({
            adviceId,
            previewId,
            candidateId: identity.candidateId,
            signalId: identity.signalId,
            snapshotId: identity.snapshotId,
            intentId,
            clientRequestId,
            patternDocumentId: preview.patternDocumentId,
            symbol: preview.pair.replace('/', ''),
            direction: intent.side,
            entryPrice: String(intent.requestedPrice),
            initialStopLoss: String(stopLoss),
            initialTakeProfit: String(intent.exitPlan.takeProfitPrice),
            entrySpreadPips: String(preview.spreadPips),
            liveRiskUsd: String(preview.liveRiskUsd),
            chromaVetoApplied: false,
            regimeSignature: preview.structure.regime,
            capturedAt: new Date(),
          });
        });
        void publishPreviewIntent({
          pair: preview.pair,
          action: preview.action,
          price: preview.liveMarketPrice,
          spreadPips: preview.spreadPips,
          adverseSlippagePips: preview.adverseSlippagePips,
          timestamp: Date.now(),
        });
      }
      const terminalEventType: OpportunityEventType = preview.status === 'READY_FOR_LIVE_REVIEW'
        ? 'PREVIEW_READY'
        : preview.status === 'ADVISOR_BLOCKED'
          ? 'CHROMA_VETO'
          : 'RISK_VETO';
      await opportunityLedger.appendEvent({
        eventType: terminalEventType,
        identity,
        intentId: preview.status === 'READY_FOR_LIVE_REVIEW' ? intentId : undefined,
        snapshotPersisted: true,
        payload: {
          previewId,
          adviceId,
          status: preview.status,
          quantity: preview.liveQuantity,
        },
      });
      const redisPersisted = preview.status === 'READY_FOR_LIVE_REVIEW'
        ? await storeLiveExecutionPreview(previewId, {
          pair: preview.pair,
          action: preview.action,
          entryPrice: String(preview.liveMarketPrice),
          liveQuantity: String(preview.liveQuantity),
          patternDocumentId: preview.patternDocumentId || '',
          structuralRegime: preview.structure.regime,
          structuralBias: preview.structure.actionBias,
          structuralResistance: String(preview.structure.resistance ?? ''),
          structuralSupport: String(preview.structure.support ?? ''),
          structuralDocumentId: preAuth.state.structuralDocumentId || '',
          createdAt: new Date().toISOString(),
        })
        : false;
      dashboard.logExecution(
        `[Live Review] ${preview.pair} ${preview.status}; no broker order transmitted`,
        preview.status === 'READY_FOR_LIVE_REVIEW' ? 'SUCCESS' : 'ALERT'
      );
      return reply.send({
        adviceId,
        previewId,
        intentId,
        clientRequestId,
        mode: 'BACKTEST',
        redisPersisted,
        structuralChromaDocumentId: preAuth.state.structuralDocumentId,
        preview,
      });
    } catch (error) {
      return reply.status(400).send({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.fastify.post('/api/trading/advisor/outcome', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const body = request.body as {
      executionId?: unknown;
      documentId?: unknown;
      exitReason?: unknown;
      netProfitUsd?: unknown;
      grossPips?: unknown;
    };
    const netProfitUsd = Number(body?.netProfitUsd);
    const grossPips = Number(body?.grossPips);
    const allowedExitReasons = new Set(['TAKE_PROFIT', 'TRAILING_STOP', 'STOP_LOSS', 'MANUAL']);
    if (
      typeof body?.executionId !== 'string' || !body.executionId.trim() ||
      typeof body?.documentId !== 'string' || !body.documentId.trim() ||
      typeof body?.exitReason !== 'string' || !allowedExitReasons.has(body.exitReason) ||
      !Number.isFinite(netProfitUsd) || !Number.isFinite(grossPips)
    ) {
      return reply.status(400).send({ error: 'Valid execution outcome fields are required' });
    }
    const executionId = body.executionId;
    const documentId = body.documentId;
    const exitReason = body.exitReason;

    const executions = await app.db
      .select({ executionId: schema.brokerExecutions.executionId })
      .from(schema.brokerExecutions)
      .where(eq(schema.brokerExecutions.executionId, executionId))
      .limit(1);
    if (executions.length === 0) {
      return reply.status(404).send({ error: 'Broker execution was not found' });
    }
    const snapshots = await app.db
      .select()
      .from(schema.vetoCandidateSnapshots)
      .where(eq(schema.vetoCandidateSnapshots.patternDocumentId, documentId))
      .limit(1);
    const candidate = snapshots[0];
    if (!candidate?.signalId || !candidate.snapshotId || !candidate.candidateId) {
      return reply.status(409).send({ error: 'Execution outcome has no durable opportunity lineage' });
    }
    const lineageRows = await app.db
      .select({
        strategyRunId: schema.opportunitySnapshots.strategyRunId,
      })
      .from(schema.opportunitySnapshots)
      .where(eq(schema.opportunitySnapshots.snapshotId, candidate.snapshotId))
      .limit(1);
    const correlationRows = await app.db
      .select({ correlationId: schema.opportunityEvents.correlationId })
      .from(schema.opportunityEvents)
      .where(eq(schema.opportunityEvents.candidateId, candidate.candidateId))
      .limit(1);
    const lineage = lineageRows[0];
    const correlation = correlationRows[0];
    if (!lineage || !correlation) {
      return reply.status(409).send({ error: 'Execution outcome lineage is incomplete' });
    }
    const liveRiskUsd = Number(candidate.liveRiskUsd);
    const entryPrice = Number(candidate.entryPrice);
    const stopPrice = Number(candidate.initialStopLoss);
    const pipSize = candidate.symbol.endsWith('JPY') ? 0.01 : 0.0001;
    const stopDistancePips = Math.abs(entryPrice - stopPrice) / pipSize;
    if (!Number.isFinite(liveRiskUsd) || liveRiskUsd <= 0 || stopDistancePips <= 0) {
      return reply.status(409).send({ error: 'Execution outcome has invalid frozen risk economics' });
    }
    const label = exitReason === 'TAKE_PROFIT'
      ? 'TARGET_BEFORE_STOP'
      : exitReason === 'STOP_LOSS'
        ? 'STOP_BEFORE_TARGET'
        : 'NEITHER';
    const outcomeKnownAt = new Date();
    const completedPayload = {
      executionId,
      label,
      netProfitUsd,
      grossPips,
    };
    const insertedOutcomes = await app.db.transaction(async (transaction) => {
      const inserted = await transaction.insert(schema.opportunityOutcomes).values({
        outcomeId: randomUUID(),
        signalId: candidate.signalId,
        executionId,
        patternDocumentId: documentId,
        experienceSource: 'LIVE',
        executed: true,
        actualExecution: true,
        liveAuthority: candidate.liveAuthority,
        outcomeType: 'ACTUAL',
        label,
        grossReturnR: String(grossPips / stopDistancePips),
        netReturnR: String(netProfitUsd / liveRiskUsd),
        grossPips: String(grossPips),
        netProfitUsd: String(netProfitUsd),
        labelDefinitionVersion: 'actual-broker-close-1.0.0',
        evaluationClosedAt: outcomeKnownAt,
        outcomeKnownAt,
      }).onConflictDoNothing().returning({
        outcomeId: schema.opportunityOutcomes.outcomeId,
      });

      if (inserted.length === 0) return inserted;

      await transaction
        .update(schema.brokerExecutions)
        .set({
          patternDocumentId: documentId,
          exitReason,
          grossPips,
          realizedPnl: netProfitUsd,
          updatedAt: new Date(),
        })
        .where(eq(schema.brokerExecutions.executionId, executionId));
      await transaction.insert(schema.opportunityEvents).values({
        eventId: randomUUID(),
        eventType: 'COMPLETED',
        candidateId: candidate.candidateId,
        strategyRunId: lineage.strategyRunId,
        signalId: candidate.signalId,
        snapshotId: candidate.snapshotId,
        ...(candidate.intentId ? { intentId: candidate.intentId } : {}),
        occurredAt: outcomeKnownAt,
        correlationId: correlation.correlationId,
        schemaVersion: '1.0.0',
        payload: completedPayload,
        payloadHash: hashOpportunityPayload(completedPayload),
      });
      return inserted;
    });

    if (insertedOutcomes.length === 0) {
      return reply.send({
        status: 'DUPLICATE',
        executionId,
      });
    }

    let updatedMemory = false;
    try {
      updatedMemory = await strategyAdvisor.updateOutcome(documentId, {
        exitReason,
        netProfitUsd,
        grossPips,
        source: 'LIVE',
        executed: true,
        actualExecution: true,
        liveAuthority: Number(candidate.liveAuthority),
      });
    } catch {
      updatedMemory = false;
    }
    if (updatedMemory) {
      await app.db.update(schema.opportunityOutcomes).set({
        indexState: 'INDEXED',
        indexedAt: new Date(),
      }).where(eq(schema.opportunityOutcomes.signalId, candidate.signalId));
    }
    return reply.send({
      status: updatedMemory ? 'SUCCESS' : 'PENDING_CHROMA_INDEX',
      executionId,
    });
  });

  app.fastify.get('/api/trading/export-session', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const query = request.query as { limit?: string; offset?: string };
    const limit = normalizeLimit(query?.limit);
    const offset = normalizeOffset(query?.offset);
    const executions = await app.db
      .select()
      .from(schema.brokerExecutions)
      .orderBy(desc(schema.brokerExecutions.receivedAt))
      .limit(limit)
      .offset(offset);
    return reply.send({
      provider: 'Interactive Brokers',
      exported_at: new Date().toISOString(),
      executions,
    });
  });

  app.fastify.get('/api/trades', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const userId = getSessionUserId(session);
    const query = request.query as { status?: string; limit?: string; offset?: string };
    const status = normalizeStatus(query?.status);
    const limit = normalizeLimit(query?.limit);
    const offset = normalizeOffset(query?.offset);

    if (!userId) {
      return reply.send({ trades: [], total: 0 });
    }

    const whereCondition = status
      ? and(eq(schema.trades.userId, userId), eq(schema.trades.status, status))
      : eq(schema.trades.userId, userId);

    const rows = await app.db
      .select()
      .from(schema.trades)
      .where(whereCondition)
      .orderBy(desc(schema.trades.openedAt))
      .limit(limit)
      .offset(offset);

    const totalRows = await app.db
      .select({ count: sql<number>`count(*)` })
      .from(schema.trades)
      .where(whereCondition);

    return reply.send({
      trades: rows.map(tradeToApiRow),
      total: toNumber(totalRows[0]?.count),
    });
  });

  app.fastify.get('/api/trades/:id', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const userId = getSessionUserId(session);
    const params = request.params as { id?: string };
    const id = (params?.id || '').trim();

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return reply.status(400).send({ error: 'Valid trade id is required' });
    }

    if (!userId) {
      return reply.status(404).send({ error: 'Trade not found' });
    }

    const rows = await app.db
      .select()
      .from(schema.trades)
      .where(and(eq(schema.trades.id, id), eq(schema.trades.userId, userId)))
      .limit(1);

    const trade = rows[0];
    if (!trade) {
      return reply.status(404).send({ error: 'Trade not found' });
    }

    const pl = toNumber(trade.pnl);
    const notional = Math.abs(toNumber(trade.entryPrice) * toNumber(trade.units));
    const plPercent = notional > 0 ? (pl / notional) * 100 : 0;

    return reply.send({
      id: trade.id,
      instrument: trade.instrument,
      direction: trade.direction,
      units: trade.units,
      entryPrice: trade.entryPrice,
      currentPrice: trade.currentPrice,
      exitPrice: null,
      pl,
      plPercent,
      status: trade.status,
      openedAt: trade.openedAt,
      closedAt: trade.closedAt,
    });
  });

}
