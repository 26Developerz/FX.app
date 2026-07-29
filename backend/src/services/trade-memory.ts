import type { PositionSide } from './trade-risk.js';

const DEFAULT_MINIMUM_WIN_RATE = 0.55;
const DEFAULT_SIGNAL_LOCK_SECONDS = 300;
const DEFAULT_REDIS_PREFIX = 'oanda';
const DEFAULT_CHROMA_TENANT = 'default_tenant';
const DEFAULT_CHROMA_DATABASE = 'default_database';
const CHROMA_EMBEDDING_DIMENSIONS = 128;

type LocalRedisValue =
  | { kind: 'string'; value: string; expiresAt: number | null }
  | { kind: 'hash'; value: Map<string, string>; expiresAt: number | null };

const localRedisStore = new Map<string, LocalRedisValue>();

function localRedisValue(key: string): LocalRedisValue | null {
  const entry = localRedisStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
    localRedisStore.delete(key);
    return null;
  }
  return entry;
}

function localRedisCommand(command: string[]): unknown {
  const [operationValue, key, ...args] = command;
  const operation = operationValue?.toUpperCase();
  if (!operation || !key) throw new Error('Local Redis command is incomplete');

  if (operation === 'SET') {
    const value = args[0] || '';
    const nx = args.includes('NX');
    if (nx && localRedisValue(key)) return null;
    const expiryIndex = args.indexOf('EX');
    const expirySeconds = Number.parseInt(args[expiryIndex + 1] || '', 10);
    localRedisStore.set(key, {
      kind: 'string',
      value,
      expiresAt:
        expiryIndex >= 0 && Number.isFinite(expirySeconds)
          ? Date.now() + expirySeconds * 1000
          : null,
    });
    return 'OK';
  }

  if (operation === 'GET') {
    const entry = localRedisValue(key);
    return entry?.kind === 'string' ? entry.value : null;
  }

  if (operation === 'HSET') {
    const current = localRedisValue(key);
    const hash = current?.kind === 'hash' ? current.value : new Map<string, string>();
    for (let index = 0; index < args.length - 1; index += 2) {
      hash.set(args[index], args[index + 1]);
    }
    localRedisStore.set(key, {
      kind: 'hash',
      value: hash,
      expiresAt: current?.expiresAt ?? null,
    });
    return hash.size;
  }

  if (operation === 'HGETALL') {
    const entry = localRedisValue(key);
    return entry?.kind === 'hash' ? [...entry.value].flat() : [];
  }

  if (operation === 'EXPIRE') {
    const entry = localRedisValue(key);
    if (!entry) return 0;
    const expirySeconds = Number.parseInt(args[0] || '', 10);
    entry.expiresAt = Date.now() + expirySeconds * 1000;
    return 1;
  }

  if (operation === 'DEL') return localRedisStore.delete(key) ? 1 : 0;
  if (operation === 'PUBLISH') return 0;
  throw new Error(`Unsupported local Redis command: ${operation}`);
}

export interface TradeMemoryContext {
  instrument: string;
  side: PositionSide;
  strategy: string;
  session: string;
  marketContext: string;
  macroTrend: MacroTrend;
  averageVolatility: number;
  triggerPrice: number;
  actualFillPrice?: number;
  slippagePips?: number;
}

export type MacroTrend = 'BULLISH_TREND' | 'BEARISH_TREND' | 'RANGING';

interface ChromaCollection {
  id: string;
}

interface ChromaQueryResult {
  metadatas?: Array<Array<Record<string, unknown> | null>>;
}

export interface HistoricalAssessment {
  allowed: boolean;
  sampleSize: number;
  wins: number;
  losses: number;
  winRate: number | null;
  sizeMultiplier: number;
}

export function calculateMarketBehavior(prices: number[]): {
  macroTrend: MacroTrend;
  averageVolatility: number;
} {
  const validPrices = prices.filter(
    (price) => Number.isFinite(price) && price > 0
  );
  if (validPrices.length < 2) {
    return { macroTrend: 'RANGING', averageVolatility: 0 };
  }

  const oldestPrice = validPrices[0];
  const currentPrice = validPrices.at(-1)!;
  const priceChange = currentPrice - oldestPrice;
  const trendThreshold = currentPrice * 0.005;
  const macroTrend =
    priceChange > trendThreshold
      ? 'BULLISH_TREND'
      : priceChange < -trendThreshold
        ? 'BEARISH_TREND'
        : 'RANGING';

  return {
    macroTrend,
    averageVolatility: Math.max(...validPrices) - Math.min(...validPrices),
  };
}

export function confidenceSizeMultiplier(winRate: number | null): number {
  if (winRate === null) return 1;
  if (winRate >= 0.75) return 1.5;
  if (winRate < 0.6) return 0.5;
  return 1;
}

export function calculateProfitPips(
  side: PositionSide,
  entryPrice: number,
  closePrice: number,
  pipLocation: number
): number {
  if (
    !Number.isFinite(entryPrice) ||
    !Number.isFinite(closePrice) ||
    !Number.isInteger(pipLocation)
  ) {
    throw new Error('Valid prices and pip location are required');
  }
  const priceChange =
    side === 'LONG' ? closePrice - entryPrice : entryPrice - closePrice;
  const pips = priceChange / 10 ** pipLocation;
  return Math.round(pips * 100_000_000) / 100_000_000;
}

export function assessHistoricalOutcomes(
  outcomes: unknown[],
  minimumWinRate = DEFAULT_MINIMUM_WIN_RATE
): HistoricalAssessment {
  const validOutcomes = outcomes.filter(
    (outcome): outcome is 'WIN' | 'LOSS' => outcome === 'WIN' || outcome === 'LOSS'
  );
  if (validOutcomes.length === 0) {
    return {
      allowed: true,
      sampleSize: 0,
      wins: 0,
      losses: 0,
      winRate: null,
      sizeMultiplier: 1,
    };
  }

  const wins = validOutcomes.filter((outcome) => outcome === 'WIN').length;
  const losses = validOutcomes.length - wins;
  const winRate = wins / validOutcomes.length;
  return {
    allowed: winRate >= minimumWinRate,
    sampleSize: validOutcomes.length,
    wins,
    losses,
    winRate,
    sizeMultiplier: confidenceSizeMultiplier(winRate),
  };
}

function contextDocument(context: TradeMemoryContext): string {
  return [
    `Instrument: ${context.instrument}`,
    `Side: ${context.side}`,
    `Strategy: ${context.strategy}`,
    `Session: ${context.session}`,
    `MacroTrend: ${context.macroTrend}`,
    `Context: ${context.marketContext}`,
  ].join(' ');
}

export function createTextEmbedding(
  text: string,
  dimensions = CHROMA_EMBEDDING_DIMENSIONS
): number[] {
  if (!Number.isInteger(dimensions) || dimensions < 1) {
    throw new Error('Embedding dimensions must be a positive integer');
  }

  const embedding = Array<number>(dimensions).fill(0);
  const tokens = text.toLowerCase().match(/[a-z0-9_.-]+/g) || [];
  for (const token of tokens) {
    let hash = 2_166_136_261;
    for (let index = 0; index < token.length; index += 1) {
      hash ^= token.charCodeAt(index);
      hash = Math.imul(hash, 16_777_619);
    }
    const unsignedHash = hash >>> 0;
    const vectorIndex = unsignedHash % dimensions;
    embedding[vectorIndex] += (unsignedHash & 1) === 0 ? 1 : -1;
  }

  const magnitude = Math.hypot(...embedding);
  if (magnitude === 0) {
    embedding[0] = 1;
    return embedding;
  }
  return embedding.map((value) => value / magnitude);
}

export class TradeMemory {
  private readonly redisUrl = process.env.REDIS_REST_URL?.replace(/\/$/, '');
  private readonly redisToken = process.env.REDIS_REST_TOKEN?.trim();
  private readonly chromaUrl = process.env.CHROMA_URL?.replace(/\/$/, '');
  private readonly chromaToken = process.env.CHROMA_TOKEN?.trim();
  private readonly redisPrefix =
    process.env.TRADING_MEMORY_KEY_PREFIX?.trim() || DEFAULT_REDIS_PREFIX;
  private readonly minimumWinRate = Number.parseFloat(
    process.env.TRADING_MEMORY_MIN_WIN_RATE || String(DEFAULT_MINIMUM_WIN_RATE)
  );
  private readonly localRedisEnabled =
    !this.redisUrl &&
    process.env.NODE_ENV !== 'production' &&
    process.env.TRADING_MEMORY_LOCAL_FALLBACK === 'true';
  private collectionId: string | null = null;

  private get redisEnabled(): boolean {
    return Boolean(this.redisUrl || this.localRedisEnabled);
  }

  private chromaCollectionUrl(collectionId: string): string {
    const tenant = encodeURIComponent(
      process.env.CHROMA_TENANT?.trim() || DEFAULT_CHROMA_TENANT
    );
    const database = encodeURIComponent(
      process.env.CHROMA_DATABASE?.trim() || DEFAULT_CHROMA_DATABASE
    );
    return `${this.chromaUrl}/api/v2/tenants/${tenant}/databases/${database}/collections/${encodeURIComponent(collectionId)}`;
  }

  get enabled(): boolean {
    return Boolean(this.redisEnabled || this.chromaUrl);
  }

  private async redisCommand(...command: string[]): Promise<unknown> {
    if (!this.redisUrl) {
      return this.localRedisEnabled ? localRedisCommand(command) : null;
    }
    const response = await fetch(this.redisUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.redisToken ? { Authorization: `Bearer ${this.redisToken}` } : {}),
      },
      body: JSON.stringify(command),
    });
    if (!response.ok) throw new Error(`Redis REST request failed: ${response.status}`);
    const payload = (await response.json()) as { result?: unknown; error?: string };
    if (payload.error) throw new Error(`Redis REST error: ${payload.error}`);
    return payload.result;
  }

  private async getCollection(): Promise<ChromaCollection | null> {
    if (!this.chromaUrl) return null;
    if (this.collectionId) return { id: this.collectionId };

    const tenant = encodeURIComponent(
      process.env.CHROMA_TENANT?.trim() || DEFAULT_CHROMA_TENANT
    );
    const database = encodeURIComponent(
      process.env.CHROMA_DATABASE?.trim() || DEFAULT_CHROMA_DATABASE
    );
    const response = await fetch(
      `${this.chromaUrl}/api/v2/tenants/${tenant}/databases/${database}/collections`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.chromaToken
            ? { Authorization: `Bearer ${this.chromaToken}` }
            : {}),
        },
        body: JSON.stringify({ name: 'trade_memory', get_or_create: true }),
      }
    );
    if (!response.ok) throw new Error(`Chroma collection request failed: ${response.status}`);
    const collection = (await response.json()) as Partial<ChromaCollection>;
    if (!collection.id) throw new Error('Chroma returned a collection without an id');
    this.collectionId = collection.id;
    return { id: collection.id };
  }

  private chromaHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(this.chromaToken ? { Authorization: `Bearer ${this.chromaToken}` } : {}),
    };
  }

  async assess(context: TradeMemoryContext): Promise<HistoricalAssessment> {
    const collection = await this.getCollection();
    if (!collection || !this.chromaUrl) {
      return assessHistoricalOutcomes([], this.minimumWinRate);
    }

    const response = await fetch(
      `${this.chromaCollectionUrl(collection.id)}/query`,
      {
        method: 'POST',
        headers: this.chromaHeaders(),
        body: JSON.stringify({
          query_embeddings: [createTextEmbedding(contextDocument(context))],
          n_results: 10,
          include: ['metadatas'],
          where: {
            $and: [
              { instrument: { $eq: context.instrument } },
              { side: { $eq: context.side } },
              { strategy: { $eq: context.strategy } },
              { session: { $eq: context.session } },
              { macroTrend: { $eq: context.macroTrend } },
            ],
          },
        }),
      }
    );
    if (!response.ok) throw new Error(`Chroma query failed: ${response.status}`);
    const results = (await response.json()) as ChromaQueryResult;
    const outcomes = (results.metadatas?.[0] || []).map(
      (metadata) => metadata?.outcome
    );
    return assessHistoricalOutcomes(outcomes, this.minimumWinRate);
  }

  async acquireSignalLock(context: TradeMemoryContext): Promise<boolean> {
    if (!this.redisEnabled) return true;
    const seconds = Number.parseInt(
      process.env.TRADING_SIGNAL_LOCK_SECONDS || String(DEFAULT_SIGNAL_LOCK_SECONDS),
      10
    );
    const key = `${this.redisPrefix}:lock:signal:${context.instrument}:${context.strategy}`;
    const result = await this.redisCommand(
      'SET',
      key,
      'LOCKED',
      'EX',
      String(seconds),
      'NX'
    );
    return result === 'OK';
  }

  async isInstrumentFrozen(instrument: string): Promise<boolean> {
    if (!this.redisEnabled) return false;
    const result = await this.redisCommand(
      'GET',
      `${this.redisPrefix}:lock:emergency_freeze:${instrument}`
    );
    return result === 'EMERGENCY_FREEZE';
  }

  async freezeInstrument(instrument: string, volatilityAtr: number): Promise<void> {
    if (!this.redisEnabled) return;
    const seconds = Number.parseInt(
      process.env.TRADING_EMERGENCY_FREEZE_SECONDS || '1800',
      10
    );
    await this.redisCommand(
      'SET',
      `${this.redisPrefix}:lock:emergency_freeze:${instrument}`,
      'EMERGENCY_FREEZE',
      'EX',
      String(seconds)
    );
    await this.redisCommand(
      'PUBLISH',
      'mobile:notifications',
      JSON.stringify({
        ticker: instrument,
        message: 'EMERGENCY FREEZE: Abnormal volatility anomaly detected. Trading halted.',
        volatilityAtr,
        time: Date.now(),
      })
    );
  }

  async updateMarketStructure(
    context: TradeMemoryContext,
    support: number,
    resistance: number
  ): Promise<void> {
    if (!this.redisEnabled) return;
    const key = `${this.redisPrefix}:memory:${context.instrument}`;
    await this.redisCommand(
      'HSET',
      key,
      'support',
      String(support),
      'resistance',
      String(resistance),
      'lastState',
      context.strategy,
      'activeTradingPeriod',
      context.session,
      'macroTrend',
      context.macroTrend,
      'averageVolatility',
      String(context.averageVolatility),
      'lastUpdated',
      String(Date.now())
    );
  }

  async rememberOpenTrade(
    tradeId: string,
    context: TradeMemoryContext
  ): Promise<void> {
    if (!this.redisEnabled) return;
    const key = `${this.redisPrefix}:trade:context:${tradeId}`;
    await this.redisCommand(
      'HSET',
      key,
      'instrument',
      context.instrument,
      'side',
      context.side,
      'strategy',
      context.strategy,
      'session',
      context.session,
      'marketContext',
      context.marketContext,
      'macroTrend',
      context.macroTrend,
      'averageVolatility',
      String(context.averageVolatility),
      'triggerPrice',
      String(context.triggerPrice),
      'actualFillPrice',
      context.actualFillPrice === undefined ? '' : String(context.actualFillPrice),
      'slippagePips',
      context.slippagePips === undefined ? '' : String(context.slippagePips)
    );
    await this.redisCommand('EXPIRE', key, '604800');
  }

  async getOpenTradeContext(tradeId: string): Promise<TradeMemoryContext | null> {
    if (!this.redisEnabled) return null;
    const result = await this.redisCommand(
      'HGETALL',
      `${this.redisPrefix}:trade:context:${tradeId}`
    );
    if (!Array.isArray(result)) return null;

    const values = new Map<string, string>();
    for (let index = 0; index < result.length - 1; index += 2) {
      if (typeof result[index] === 'string' && typeof result[index + 1] === 'string') {
        values.set(result[index], result[index + 1]);
      }
    }
    const side = values.get('side');
    const instrument = values.get('instrument');
    const strategy = values.get('strategy');
    const session = values.get('session');
    const marketContext = values.get('marketContext');
    const macroTrend = values.get('macroTrend');
    const averageVolatility = Number.parseFloat(
      values.get('averageVolatility') || ''
    );
    const triggerPrice = Number.parseFloat(values.get('triggerPrice') || '');
    const actualFillPrice = Number.parseFloat(values.get('actualFillPrice') || '');
    const slippagePips = Number.parseFloat(values.get('slippagePips') || '');
    if (
      !instrument ||
      (side !== 'LONG' && side !== 'SHORT') ||
      !strategy ||
      !session ||
      !marketContext ||
      (macroTrend !== 'BULLISH_TREND' &&
        macroTrend !== 'BEARISH_TREND' &&
        macroTrend !== 'RANGING') ||
      !Number.isFinite(averageVolatility) ||
      !Number.isFinite(triggerPrice)
    ) {
      return null;
    }
    return {
      instrument,
      side,
      strategy,
      session,
      marketContext,
      macroTrend,
      averageVolatility,
      triggerPrice,
      ...(Number.isFinite(actualFillPrice) ? { actualFillPrice } : {}),
      ...(Number.isFinite(slippagePips) ? { slippagePips } : {}),
    };
  }

  async forgetOpenTrade(tradeId: string): Promise<void> {
    if (!this.redisEnabled) return;
    await this.redisCommand(
      'DEL',
      `${this.redisPrefix}:trade:context:${tradeId}`
    );
  }

  async recordOutcome(
    tradeId: string,
    context: TradeMemoryContext,
    realizedPnl: number,
    profitPips: number
  ): Promise<void> {
    const collection = await this.getCollection();
    if (!collection || !this.chromaUrl) return;
    const response = await fetch(
      `${this.chromaCollectionUrl(collection.id)}/add`,
      {
        method: 'POST',
        headers: this.chromaHeaders(),
        body: JSON.stringify({
          ids: [`trade_perf_${tradeId}_${Date.now()}`],
          embeddings: [createTextEmbedding(contextDocument(context))],
          documents: [contextDocument(context)],
          metadatas: [
            {
              instrument: context.instrument,
              side: context.side,
              strategy: context.strategy,
              session: context.session,
              macroTrend: context.macroTrend,
              averageVolatility: context.averageVolatility,
              marketCondition: context.marketContext,
              triggerPrice: context.triggerPrice,
              ...(context.actualFillPrice === undefined
                ? {}
                : { actualFillPrice: context.actualFillPrice }),
              ...(context.slippagePips === undefined
                ? {}
                : { slippagePips: context.slippagePips }),
              outcome: realizedPnl > 0 ? 'WIN' : 'LOSS',
              realizedPnl,
              profitPips,
              closedAt: Date.now(),
            },
          ],
        }),
      }
    );
    if (!response.ok) throw new Error(`Chroma add failed: ${response.status}`);
  }
}