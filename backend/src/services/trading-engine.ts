import { and, eq, sql } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import { resolveOandaCredentials } from '../config/oanda-credentials.js';
import { classifyInstrumentAsset } from './instrument-scanner.js';
import { updateSignalOutcome } from './signal-outcomes.js';
import {
  evaluatePrecisionEntry,
  type PrecisionEntrySnapshot,
  type StrategyCandle,
} from './precision-entry-strategy.js';
import {
  calculatePositiveTrailDistance,
  calculatePullbackRiskLevels,
  formatSignedUnits,
  getEntryPrice,
  getExitPrice,
  getInstrumentQuoteCurrency,
  isOandaPriceTradeable,
  resolveFixedValueOrderUnits,
  resolveConservativeCrossRate,
  resolveQuoteToHomeConversionFactor,
  type ExecutableQuote,
  type OandaHomeConversion,
  type PositionSide,
} from './trade-risk.js';
import { saveEmergencyTradeRecord } from './trade-logger.js';
import {
  TradeMemory,
  calculateMarketBehavior,
  calculateProfitPips,
  type HistoricalAssessment,
  type TradeMemoryContext,
} from './trade-memory.js';
import {
  calculateAverageTrueRange,
  calculateSlippagePips,
  isFlashSpike,
  isHighImpactNewsImminent,
} from './market-safety.js';

interface PriceData {
  bids?: Array<{ price: string }>;
  asks?: Array<{ price: string }>;
  tradeable?: boolean;
  status?: string;
  quoteHomeConversionFactors?: {
    positiveUnits?: string;
    negativeUnits?: string;
  };
}

interface InstrumentSpecification {
  type: string;
  tags?: Array<{ type?: string; name?: string }>;
  displayPrecision: number;
  pipLocation: number;
  tradeUnitsPrecision: number;
  minimumTradeSize: string;
  minimumTrailingStopDistance?: string;
  minimumGuaranteedStopLossDistance?: string;
  maximumOrderUnits?: string;
  maximumPositionSize?: string;
  guaranteedStopLossOrderMode?: 'DISABLED' | 'ALLOWED' | 'REQUIRED';
}

interface BrokerQuote extends ExecutableQuote {
  tradeable: boolean;
  quoteHomeConversionFactors?: PriceData['quoteHomeConversionFactors'];
  homeConversions?: OandaHomeConversion[];
}

interface OandaTrade {
  state?: 'OPEN' | 'CLOSED';
  unrealizedPL?: string;
  realizedPL?: string;
  averageClosePrice?: string;
  closeTime?: string;
  stopLossOrder?: { price?: string };
  guaranteedStopLossOrder?: { price?: string };
  trailingStopLossOrder?: { distance?: string };
}

const RECONCILIATION_INTERVAL_MS = 5000;
const STRATEGY_HISTORY_COUNT = 100;
const INSTRUMENT_BATCH_SIZE = 4;
const STRATEGY_TIMEFRAMES = ['M1', 'M5', 'M15'] as const;
type StrategyTimeframe = (typeof STRATEGY_TIMEFRAMES)[number];
const CANDLE_REFRESH_INTERVAL_MS: Record<StrategyTimeframe, number> = {
  M1: 60_000,
  M5: 5 * 60_000,
  M15: 15 * 60_000,
};
const FIXED_ORDER_HOME_VALUE = 100;
const PERSISTENCE_RETRY_DELAY_MS = 2000;
const MAX_PERSISTENCE_ATTEMPTS = 10;
const TRAILING_STOP_PIPS = Number.parseFloat(
  process.env.TRADING_TRAILING_STOP_PIPS || '15'
);
const TRAILING_STOP_BUFFER_PIPS = Number.parseFloat(
  process.env.TRADING_TRAILING_STOP_BUFFER_PIPS || '3'
);

interface VolatileTradeRecord {
  userId: string;
  signalHistoryId: null;
  oandaTradeId: string;
  instrument: string;
  direction: PositionSide;
  units: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number;
  takeProfit: number;
  trailingStopDistance: number;
  pnl: number;
  openedAt: Date;
}

async function callOandaApi(
  path: string,
  apiKey: string,
  environment: string,
  method = 'GET',
  body?: object
): Promise<Response> {
  const baseUrl =
    environment === 'live'
      ? 'https://api-fxtrade.oanda.com/v3'
      : 'https://api-fxpractice.oanda.com/v3';

  let attempts = 0;
  while (attempts < 2) {
    attempts++;
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (response.status === 429 && attempts < 2) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        continue;
      }

      return response;
    } catch (error) {
      if (attempts >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }

  throw new Error('Failed to call OANDA API');
}

export class TradingEngine {
  private cancelled = false;
  private readonly volatileTrades = new Map<string, VolatileTradeRecord>();
  private readonly volatileTradeIdsByInstrument = new Map<string, string>();
  private readonly instruments: string[];
  private readonly instrumentSpecifications = new Map<
    string,
    InstrumentSpecification
  >();
  private readonly candleSnapshots = new Map<
    string,
    Partial<Record<StrategyTimeframe, StrategyCandle[]>>
  >();
  private readonly strategySnapshots = new Map<string, PrecisionEntrySnapshot>();
  private readonly tradeMemory = new TradeMemory();
  private readonly tradeMemoryContexts = new Map<string, TradeMemoryContext>();
  private readonly lastEmittedSignalCandle = new Map<string, string>();
  private readonly candlesRefreshedAt = new Map<
    string,
    Record<StrategyTimeframe, number>
  >();

  constructor(
    private readonly app: App,
    private readonly userId: string,
    instruments: string[]
  ) {
    this.instruments = [...new Set(instruments)];
    if (this.instruments.length === 0) {
      throw new Error('Trading engine requires at least one scanned instrument');
    }

    for (const instrument of this.instruments) {
      this.candleSnapshots.set(instrument, {});
      this.candlesRefreshedAt.set(instrument, { M1: 0, M5: 0, M15: 0 });
    }
  }

  cancel(): void {
    this.cancelled = true;
  }

  private trackVolatileTrade(trade: VolatileTradeRecord): void {
    this.volatileTrades.set(trade.oandaTradeId, trade);
    this.volatileTradeIdsByInstrument.set(trade.instrument, trade.oandaTradeId);
  }

  private removeVolatileTrade(trade: VolatileTradeRecord): void {
    this.volatileTrades.delete(trade.oandaTradeId);
    if (
      this.volatileTradeIdsByInstrument.get(trade.instrument) ===
      trade.oandaTradeId
    ) {
      this.volatileTradeIdsByInstrument.delete(trade.instrument);
    }
  }

  private persistVolatileTrade(
    trade: VolatileTradeRecord,
    attempt = 1
  ): void {
    void (async () => {
      try {
        await this.app.db.insert(schema.trades).values(trade);
        this.removeVolatileTrade(trade);
        this.app.logger.info(
          { oandaTradeId: trade.oandaTradeId, instrument: trade.instrument, attempt },
          'Persisted protected trade'
        );
      } catch (error) {
        if (attempt < MAX_PERSISTENCE_ATTEMPTS) {
          const timer = setTimeout(
            () => this.persistVolatileTrade(trade, attempt + 1),
            PERSISTENCE_RETRY_DELAY_MS
          );
          timer.unref();
          return;
        }

        let emergencyLogPath: string | undefined;
        try {
          emergencyLogPath = await saveEmergencyTradeRecord(trade, error);
        } catch (logError) {
          this.app.logger.error(
            { err: logError, instrument: trade.instrument, oandaTradeId: trade.oandaTradeId },
            'Failed to write emergency trade record'
          );
        }
        this.app.logger.error(
          {
            err: error,
            instrument: trade.instrument,
            oandaTradeId: trade.oandaTradeId,
            emergencyLogPath,
          },
          'Trade remains protected at OANDA but could not be persisted'
        );
      }
    })();
  }

  getStrategySnapshot(instrument: string): PrecisionEntrySnapshot | null {
    const snapshot = this.strategySnapshots.get(instrument);
    return snapshot ? { ...snapshot } : null;
  }

  private getTradingSession(): string {
    const hour = new Date().getUTCHours();
    if (hour >= 13 && hour < 16) return 'LONDON_NEW_YORK_OVERLAP';
    if (hour >= 8 && hour < 16) return 'LONDON_SESSION';
    if (hour >= 13 && hour < 21) return 'NEW_YORK_SESSION';
    return 'ASIAN_SESSION';
  }

  private async approveMemoryEntry(
    context: TradeMemoryContext,
    support: number,
    resistance: number
  ): Promise<HistoricalAssessment | null> {
    try {
      await this.tradeMemory.updateMarketStructure(context, support, resistance);
      const assessment = await this.tradeMemory.assess(context);
      if (!assessment.allowed) {
        this.app.logger.info(
          {
            userId: this.userId,
            instrument: context.instrument,
            strategy: context.strategy,
            sampleSize: assessment.sampleSize,
            wins: assessment.wins,
            losses: assessment.losses,
            historicalWinRate: assessment.winRate,
          },
          'Memory gate blocked precision entry'
        );
        return null;
      }

      const acquired = await this.tradeMemory.acquireSignalLock(context);
      if (!acquired) {
        this.app.logger.info(
          {
            userId: this.userId,
            instrument: context.instrument,
            strategy: context.strategy,
          },
          'Signal throttle blocked duplicate precision entry'
        );
      }
      return acquired ? assessment : null;
    } catch (error) {
      const failOpen = process.env.TRADING_MEMORY_FAIL_OPEN === 'true';
      this.app.logger.error(
        { err: error, userId: this.userId, instrument: context.instrument, failOpen },
        'Trading memory gate unavailable'
      );
      return failOpen
        ? {
            allowed: true,
            sampleSize: 0,
            wins: 0,
            losses: 0,
            winRate: null,
            sizeMultiplier: 1,
          }
        : null;
    }
  }

  private async refreshInstrumentCandles(
    accountId: string,
    apiKey: string,
    environment: string,
    instrument: string,
    allowEntries: boolean
  ): Promise<void> {
    const refreshedAt = this.candlesRefreshedAt.get(instrument);
    const candlesByTimeframe = this.candleSnapshots.get(instrument);
    if (!refreshedAt || !candlesByTimeframe) return;

    const now = Date.now();
    const dueTimeframes = STRATEGY_TIMEFRAMES.filter(
      (timeframe) =>
        now - refreshedAt[timeframe] >= CANDLE_REFRESH_INTERVAL_MS[timeframe]
    );
    if (dueTimeframes.length === 0) return;

    const refreshedCandles = await Promise.all(
      dueTimeframes.map(async (timeframe) => {
        const response = await callOandaApi(
          `/instruments/${instrument}/candles?granularity=${timeframe}&count=${STRATEGY_HISTORY_COUNT}&price=M`,
          apiKey,
          environment
        );
        if (!response.ok) {
          throw new Error(
            `Failed to refresh ${timeframe} strategy candles: ${response.status}`
          );
        }

        const data = (await response.json()) as {
          candles?: Array<{
            time?: string;
            complete?: boolean;
            mid?: { o?: string; h?: string; l?: string; c?: string };
          }>;
        };
        const candles = (data.candles || [])
          .filter((candle) => candle.complete && candle.time && candle.mid)
          .map((candle) => ({
            time: candle.time!,
            open: parseFloat(candle.mid?.o || ''),
            high: parseFloat(candle.mid?.h || ''),
            low: parseFloat(candle.mid?.l || ''),
            close: parseFloat(candle.mid?.c || ''),
          }));
        return { timeframe, candles };
      })
    );

    for (const { timeframe, candles } of refreshedCandles) {
      candlesByTimeframe[timeframe] = candles;
      refreshedAt[timeframe] = now;
    }

    const m1Candles = candlesByTimeframe.M1;
    const m5Candles = candlesByTimeframe.M5;
    const m15Candles = candlesByTimeframe.M15;
    if (!m1Candles || !m5Candles || !m15Candles) return;

    if (await this.tradeMemory.isInstrumentFrozen(instrument)) {
      this.app.logger.warn(
        { userId: this.userId, instrument },
        'Skipped instrument during emergency volatility freeze'
      );
      return;
    }

    const currentM1Candle = m1Candles.at(-1);
    const previousM1Candle = m1Candles.at(-2);
    const volatilityAtr = calculateAverageTrueRange(m1Candles);
    const spikeMultiplier = Number.parseFloat(
      process.env.TRADING_FLASH_SPIKE_ATR_MULTIPLIER || '2.5'
    );
    if (
      currentM1Candle &&
      previousM1Candle &&
      volatilityAtr !== null &&
      isFlashSpike(
        currentM1Candle.close,
        previousM1Candle.close,
        volatilityAtr,
        spikeMultiplier
      )
    ) {
      await this.tradeMemory.freezeInstrument(instrument, volatilityAtr);
      this.app.logger.warn(
        {
          userId: this.userId,
          instrument,
          currentPrice: currentM1Candle.close,
          previousPrice: previousM1Candle.close,
          volatilityAtr,
          spikeMultiplier,
        },
        'Flash spike detected; instrument processing frozen'
      );
      return;
    }

    const strategySnapshot = evaluatePrecisionEntry(
      m1Candles,
      m5Candles,
      m15Candles
    );
    if (!strategySnapshot) return;
    this.strategySnapshots.set(instrument, strategySnapshot);

    const signalCandle = m1Candles.at(-1)?.time;
    if (
      strategySnapshot.signal &&
      signalCandle &&
      this.lastEmittedSignalCandle.get(instrument) !== signalCandle
    ) {
      this.app.logger.info(
        {
          userId: this.userId,
          instrument,
          signal: strategySnapshot.signal,
          signalCandle,
          m15Ema21: strategySnapshot.m15Ema21,
          m5Rsi10: strategySnapshot.m5Rsi10,
          m1Ema9: strategySnapshot.m1Ema9,
          m1Ema21: strategySnapshot.m1Ema21,
          reversalPattern: strategySnapshot.reversalPattern,
        },
        'Precision entry candidate detected'
      );

      if (
        allowEntries &&
        strategySnapshot.pullbackCandle &&
        strategySnapshot.pullbackExtreme !== null
      ) {
        if (await isHighImpactNewsImminent()) {
          this.app.logger.warn(
            { userId: this.userId, instrument },
            'Skipped precision entry before imminent high-impact news'
          );
          return;
        }
        const support = Math.min(...m1Candles.map((candle) => candle.low));
        const resistance = Math.max(...m1Candles.map((candle) => candle.high));
        const marketBehavior = calculateMarketBehavior(
          m15Candles.map((candle) => candle.close)
        );
        const memoryContext: TradeMemoryContext = {
          instrument,
          side: strategySnapshot.signal,
          strategy: `${strategySnapshot.reversalPattern || 'PRECISION'}_PULLBACK`,
          session: this.getTradingSession(),
          marketContext: [
            `M15 anchor ${strategySnapshot.anchorDirection || 'NONE'}`,
            `M5 RSI ${strategySnapshot.m5Rsi10.toFixed(2)}`,
            `M1 EMA9 ${strategySnapshot.m1Ema9}`,
            `M1 EMA21 ${strategySnapshot.m1Ema21}`,
          ].join(', '),
          ...marketBehavior,
          triggerPrice: m1Candles.at(-1)!.close,
        };
        const memoryAssessment = await this.approveMemoryEntry(
          memoryContext,
          support,
          resistance
        );
        if (!memoryAssessment) return;

        const opened = await this.executeProtectedEntry(
          accountId,
          apiKey,
          environment,
          instrument,
          strategySnapshot.signal,
          strategySnapshot.pullbackExtreme,
          memoryContext,
          memoryAssessment.sizeMultiplier
        );
        if (opened) this.lastEmittedSignalCandle.set(instrument, signalCandle);
      }
    }
  }

  private async getExecutableQuote(
    accountId: string,
    apiKey: string,
    environment: string,
    instrument: string
  ): Promise<BrokerQuote> {
    const response = await callOandaApi(
      `/accounts/${accountId}/pricing?instruments=${instrument}&includeHomeConversions=true`,
      apiKey,
      environment
    );
    if (!response.ok) throw new Error(`Failed to fetch prices: ${response.status}`);

    const data = (await response.json()) as {
      prices?: PriceData[];
      homeConversions?: OandaHomeConversion[];
    };
    const quote = data.prices?.[0];
    const bid = parseFloat(quote?.bids?.[0]?.price || '');
    const ask = parseFloat(quote?.asks?.[0]?.price || '');
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) {
      throw new Error(`Invalid price quote for ${instrument}`);
    }
    return {
      bid,
      ask,
      tradeable: isOandaPriceTradeable(quote?.tradeable, quote?.status),
      quoteHomeConversionFactors: quote?.quoteHomeConversionFactors,
      homeConversions: data.homeConversions,
    };
  }

  private async getAccountSummary(
    accountId: string,
    apiKey: string,
    environment: string
  ): Promise<{ currency: string }> {
    const response = await callOandaApi(
      `/accounts/${accountId}/summary`,
      apiKey,
      environment
    );
    if (!response.ok) {
      throw new Error(`Failed to fetch account summary: ${response.status}`);
    }

    const data = (await response.json()) as {
      account?: { currency?: string };
    };
    const currency = data.account?.currency?.trim().toUpperCase();
    if (!currency) throw new Error('OANDA account currency is required');

    return { currency };
  }

  private async getManualQuoteToHomeConversionFactor(
    accountId: string,
    apiKey: string,
    environment: string,
    instrument: string,
    accountHomeCurrency: string
  ): Promise<number | null> {
    const quoteCurrency = getInstrumentQuoteCurrency(instrument);
    if (!quoteCurrency) return null;
    if (quoteCurrency === accountHomeCurrency) return 1;

    const getCrossQuote = async (
      crossInstrument: string
    ): Promise<ExecutableQuote | undefined> => {
      const response = await callOandaApi(
        `/accounts/${accountId}/pricing?instruments=${crossInstrument}`,
        apiKey,
        environment
      );
      if (!response.ok) return undefined;

      const data = (await response.json()) as { prices?: PriceData[] };
      const price = data.prices?.[0];
      const bid = Number.parseFloat(price?.bids?.[0]?.price || '');
      const ask = Number.parseFloat(price?.asks?.[0]?.price || '');
      return Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid
        ? { bid, ask }
        : undefined;
    };

    const directQuote = await getCrossQuote(
      `${quoteCurrency}_${accountHomeCurrency}`
    );
    if (directQuote) return resolveConservativeCrossRate(directQuote, undefined);

    const reverseQuote = await getCrossQuote(
      `${accountHomeCurrency}_${quoteCurrency}`
    );
    return resolveConservativeCrossRate(undefined, reverseQuote);
  }

  private async getInstrumentSpecification(
    accountId: string,
    apiKey: string,
    environment: string,
    instrument: string
  ): Promise<InstrumentSpecification> {
    const cached = this.instrumentSpecifications.get(instrument);
    if (cached) return cached;

    const response = await callOandaApi(
      `/accounts/${accountId}/instruments?instruments=${instrument}`,
      apiKey,
      environment
    );
    if (!response.ok) {
      throw new Error(`Failed to fetch instrument specification: ${response.status}`);
    }
    const data = (await response.json()) as {
      instruments?: InstrumentSpecification[];
    };
    const specification = data.instruments?.[0];
    if (!specification) throw new Error(`No instrument specification for ${instrument}`);
    this.instrumentSpecifications.set(instrument, specification);
    return specification;
  }

  private async updateTradeProtection(
    accountId: string,
    apiKey: string,
    environment: string,
    tradeId: string,
    specification: InstrumentSpecification,
    stopLossPrice: number,
    takeProfitPrice?: number
  ): Promise<void> {
    const precision = specification.displayPrecision;
    const stopLoss = { price: stopLossPrice.toFixed(precision), timeInForce: 'GTC' };
    const response = await callOandaApi(
      `/accounts/${accountId}/trades/${tradeId}/orders`,
      apiKey,
      environment,
      'PUT',
      {
        ...(specification.guaranteedStopLossOrderMode === 'REQUIRED'
          ? { guaranteedStopLoss: stopLoss }
          : { stopLoss }),
        ...(takeProfitPrice === undefined
          ? {}
          : {
              takeProfit: {
                price: takeProfitPrice.toFixed(precision),
                timeInForce: 'GTC',
              },
            }),
      }
    );
    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `Failed to update trade protection: ${response.status} ${body.slice(0, 500)}`
      );
    }
  }

  private async closeUnprotectedTrade(
    accountId: string,
    apiKey: string,
    environment: string,
    tradeId: string
  ): Promise<void> {
    const response = await callOandaApi(
      `/accounts/${accountId}/trades/${tradeId}/close`,
      apiKey,
      environment,
      'PUT',
      { units: 'ALL' }
    );
    if (!response.ok) {
      throw new Error(`CRITICAL: Failed to close unprotected trade ${tradeId}`);
    }
  }

  private async createBrokerTrailingStop(
    accountId: string,
    apiKey: string,
    environment: string,
    tradeId: string,
    distance: number,
    displayPrecision: number
  ): Promise<void> {
    const response = await callOandaApi(
      `/accounts/${accountId}/orders`,
      apiKey,
      environment,
      'POST',
      {
        order: {
          type: 'TRAILING_STOP_LOSS',
          tradeID: tradeId,
          distance: distance.toFixed(displayPrecision),
          timeInForce: 'GTC',
        },
      }
    );
    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `Failed to create trailing stop: ${response.status} ${body.slice(0, 500)}`
      );
    }
  }

  private async executeProtectedEntry(
    accountId: string,
    apiKey: string,
    environment: string,
    instrument: string,
    side: PositionSide,
    pullbackExtreme: number,
    memoryContext?: TradeMemoryContext,
    memorySizeMultiplier = 1
  ): Promise<boolean> {
    if (this.volatileTradeIdsByInstrument.has(instrument)) return false;

    const existingTrade = await this.app.db.query.trades.findFirst({
      where: and(
        eq(schema.trades.userId, this.userId),
        eq(schema.trades.instrument, instrument),
        eq(schema.trades.status, 'open')
      ),
    });
    if (existingTrade) return false;

    const [quote, specification, accountSummary] = await Promise.all([
      this.getExecutableQuote(accountId, apiKey, environment, instrument),
      this.getInstrumentSpecification(accountId, apiKey, environment, instrument),
      this.getAccountSummary(accountId, apiKey, environment),
    ]);
    const assetClass = classifyInstrumentAsset(specification);
    if (assetClass === 'unsupported') {
      this.app.logger.info(
        { instrument, instrumentType: specification.type },
        'Skipped instrument without a Forex or cryptocurrency execution profile'
      );
      return false;
    }

    const expectedEntryPrice = getEntryPrice(side, quote);
    if (!quote.tradeable) {
      this.app.logger.info(
        { instrument, side },
        'Skipped entry while OANDA marks instrument non-tradeable'
      );
      return false;
    }

    const minimumStopDistance = Number.parseFloat(
      specification.minimumTrailingStopDistance || '0'
    );
    const minimumGuaranteedStopDistance = Number.parseFloat(
      specification.minimumGuaranteedStopLossDistance || '0'
    );
    const requiredMinimumStopDistance = Math.max(
      Number.isFinite(minimumStopDistance) ? minimumStopDistance : 0,
      specification.guaranteedStopLossOrderMode === 'REQUIRED' &&
        Number.isFinite(minimumGuaranteedStopDistance)
        ? minimumGuaranteedStopDistance
        : 0
    );
    const parsedMinimumUnits = Number.parseFloat(specification.minimumTradeSize);
    if (!Number.isFinite(parsedMinimumUnits) || parsedMinimumUnits <= 0) {
      throw new Error(`Invalid minimum trade size for ${instrument}`);
    }
    if (
      !Number.isInteger(specification.displayPrecision) ||
      specification.displayPrecision < 0 ||
      specification.displayPrecision > 20
    ) {
      throw new Error(`Invalid display precision for ${instrument}`);
    }
    const maximumUnits = Number.parseFloat(specification.maximumOrderUnits || '');
    const maximumPositionSize = Number.parseFloat(
      specification.maximumPositionSize || ''
    );
    let quoteToHomeConversionFactor = resolveQuoteToHomeConversionFactor(
      instrument,
      accountSummary.currency,
      side === 'LONG'
        ? quote.quoteHomeConversionFactors?.positiveUnits
        : quote.quoteHomeConversionFactors?.negativeUnits,
      quote.homeConversions
    );
    if (quoteToHomeConversionFactor === null) {
      quoteToHomeConversionFactor =
        await this.getManualQuoteToHomeConversionFactor(
          accountId,
          apiKey,
          environment,
          instrument,
          accountSummary.currency
        );
    }
    if (quoteToHomeConversionFactor === null) {
      throw new Error(`Missing home conversion factor for ${instrument}`);
    }
    const useDynamicMemorySizing =
      process.env.TRADING_MEMORY_DYNAMIC_SIZING === 'true';
    const targetHomeValue =
      FIXED_ORDER_HOME_VALUE *
      (useDynamicMemorySizing ? memorySizeMultiplier : 1);
    const units = resolveFixedValueOrderUnits({
      targetHomeValue,
      entryPrice: expectedEntryPrice,
      quoteToHomeConversionFactor,
      minimumTradeSize: parsedMinimumUnits,
      tradeUnitsPrecision: specification.tradeUnitsPrecision,
      maximumOrderUnits: maximumUnits,
      maximumPositionSize,
    });
    if (units === null) {
      this.app.logger.warn(
        {
          instrument,
          side,
          assetClass,
          targetHomeValue,
          maximumUnits,
          maximumPositionSize,
        },
        'Skipped entry because OANDA limits prevent fixed-value sizing'
      );
      return false;
    }

    const precision = specification.displayPrecision;
    const expectedRisk = calculatePullbackRiskLevels({
      side,
      entryPrice: expectedEntryPrice,
      pullbackExtreme,
      brokerMinimumStopDistance: requiredMinimumStopDistance,
      displayPrecision: precision,
    });
    if (!expectedRisk) {
      this.app.logger.info(
        {
          instrument,
          side,
          expectedEntryPrice,
          pullbackExtreme,
          requiredMinimumStopDistance,
        },
        'Skipped entry because the exact pullback stop violates broker distance rules'
      );
      return false;
    }
    const protectiveStop = {
      price: expectedRisk.stopLossPrice.toFixed(precision),
      timeInForce: 'GTC',
    };
    const response = await callOandaApi(
      `/accounts/${accountId}/orders`,
      apiKey,
      environment,
      'POST',
      {
        order: {
          units: formatSignedUnits(
            side,
            units,
            specification.tradeUnitsPrecision
          ),
          instrument,
          timeInForce: 'FOK',
          type: 'MARKET',
          positionFill: 'OPEN_ONLY',
          ...(specification.guaranteedStopLossOrderMode === 'REQUIRED'
            ? { guaranteedStopLossOnFill: protectiveStop }
            : { stopLossOnFill: protectiveStop }),
          takeProfitOnFill: {
            price: expectedRisk.takeProfitPrice.toFixed(precision),
            timeInForce: 'GTC',
          },
        },
      }
    );
    const responseData = (await response.json()) as {
      errorMessage?: string;
      orderFillTransaction?: {
        price?: string;
        tradeOpened?: { tradeID?: string };
      };
    };
    const tradeId = responseData.orderFillTransaction?.tradeOpened?.tradeID;
    const fillPrice = Number.parseFloat(responseData.orderFillTransaction?.price || '');
    if (!response.ok || !tradeId || !Number.isFinite(fillPrice)) {
      throw new Error(
        `Failed to open ${side} ${instrument}: ${responseData.errorMessage || response.status}`
      );
    }

    if (memoryContext) {
      memoryContext.actualFillPrice = fillPrice;
      memoryContext.slippagePips = calculateSlippagePips(
        memoryContext.triggerPrice,
        fillPrice,
        specification.pipLocation
      );
    }

    const actualRisk = calculatePullbackRiskLevels({
      side,
      entryPrice: fillPrice,
      pullbackExtreme,
      brokerMinimumStopDistance: requiredMinimumStopDistance,
      displayPrecision: precision,
    });
    if (!actualRisk) {
      await this.closeUnprotectedTrade(accountId, apiKey, environment, tradeId);
      throw new Error(
        `Fill price invalidated exact pullback stop distance for ${instrument}`
      );
    }
    try {
      await this.updateTradeProtection(
        accountId,
        apiKey,
        environment,
        tradeId,
        specification,
        actualRisk.stopLossPrice,
        actualRisk.takeProfitPrice
      );
    } catch (error) {
      await this.closeUnprotectedTrade(accountId, apiKey, environment, tradeId);
      throw error;
    }

    const tradeRecord: VolatileTradeRecord = {
      userId: this.userId,
      signalHistoryId: null,
      oandaTradeId: tradeId,
      instrument,
      direction: side,
      units,
      entryPrice: fillPrice,
      currentPrice: fillPrice,
      stopLoss: actualRisk.stopLossPrice,
      takeProfit: actualRisk.takeProfitPrice,
      trailingStopDistance: actualRisk.stopDistance,
      pnl: 0,
      openedAt: new Date(),
    };
    if (memoryContext) {
      this.tradeMemoryContexts.set(tradeId, memoryContext);
      void this.tradeMemory.rememberOpenTrade(tradeId, memoryContext).catch((error) => {
        this.app.logger.error(
          { err: error, tradeId, instrument },
          'Failed to persist open trade memory context'
        );
      });
    }
    this.trackVolatileTrade(tradeRecord);
    this.persistVolatileTrade(tradeRecord);

    this.app.logger.info(
      {
        userId: this.userId,
        instrument,
        assetClass,
        side,
        units,
        allocatedHomeValue:
          units * expectedEntryPrice * quoteToHomeConversionFactor,
        targetHomeValue,
        memorySizeMultiplier,
        dynamicMemorySizing: useDynamicMemorySizing,
        entryPrice: fillPrice,
        stopLossPrice: actualRisk.stopLossPrice,
        takeProfitPrice: actualRisk.takeProfitPrice,
      },
      'Opened protected precision trade'
    );
    return true;
  }

  private async getOandaTrade(
    accountId: string,
    apiKey: string,
    environment: string,
    tradeId: string
  ): Promise<OandaTrade | null> {
    const response = await callOandaApi(
      `/accounts/${accountId}/trades/${tradeId}`,
      apiKey,
      environment
    );

    if (response.status === 404) {
      const closedResponse = await callOandaApi(
        `/accounts/${accountId}/trades?state=CLOSED&ids=${encodeURIComponent(tradeId)}`,
        apiKey,
        environment
      );
      if (!closedResponse.ok) {
        throw new Error(
          `Failed to search closed OANDA trade ${tradeId}: ${closedResponse.status}`
        );
      }

      const data = (await closedResponse.json()) as { trades?: OandaTrade[] };
      return data.trades?.[0] ?? null;
    }

    if (!response.ok) {
      throw new Error(`Failed to fetch OANDA trade ${tradeId}: ${response.status}`);
    }

    const data = (await response.json()) as { trade?: OandaTrade };
    if (!data.trade) throw new Error(`No OANDA trade data for ${tradeId}`);
    return data.trade;
  }

  private async cancelMissingLocalTrade(
    trade: typeof schema.trades.$inferSelect
  ): Promise<void> {
    const updated = await this.app.db
      .update(schema.trades)
      .set({ status: 'cancelled', closedAt: new Date() })
      .where(and(eq(schema.trades.id, trade.id), eq(schema.trades.status, 'open')))
      .returning({ id: schema.trades.id });

    if (updated.length > 0) {
      this.app.logger.warn(
        {
          userId: this.userId,
          tradeId: trade.id,
          oandaTradeId: trade.oandaTradeId,
          instrument: trade.instrument,
        },
        'Cancelled stale local trade missing from OANDA account'
      );
    }
  }

  private async reconcileClosedTrade(
    accountId: string,
    apiKey: string,
    environment: string,
    trade: typeof schema.trades.$inferSelect,
    oandaTrade: OandaTrade
  ): Promise<void> {
    const realizedPnl = parseFloat(oandaTrade.realizedPL || '');
    if (!Number.isFinite(realizedPnl)) {
      throw new Error(`Missing realized P&L for trade ${trade.oandaTradeId}`);
    }

    const parsedClosePrice = parseFloat(oandaTrade.averageClosePrice || '');
    const closeTime = oandaTrade.closeTime ? new Date(oandaTrade.closeTime) : new Date();
    const closedAt = Number.isNaN(closeTime.getTime()) ? new Date() : closeTime;

    await updateSignalOutcome(this.app, trade.signalHistoryId, realizedPnl, closedAt);

    const reconciled = await this.app.db.transaction(async (transaction) => {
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
        .where(and(eq(schema.trades.id, trade.id), eq(schema.trades.status, 'open')))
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
        .where(eq(schema.tradingSessions.userId, this.userId));

      return true;
    });

    if (reconciled) {
      this.app.logger.info(
        {
          userId: this.userId,
          tradeId: trade.id,
          oandaTradeId: trade.oandaTradeId,
          realizedPnl,
        },
        'Reconciled closed OANDA trade'
      );
      await this.archiveClosedTradeMemory(
        accountId,
        apiKey,
        environment,
        trade.oandaTradeId,
        trade.instrument,
        trade.direction,
        trade.entryPrice,
        Number.isFinite(parsedClosePrice) ? parsedClosePrice : trade.currentPrice,
        realizedPnl
      );
    }
  }

  async archiveClosedTradeMemory(
    accountId: string,
    apiKey: string,
    environment: string,
    tradeId: string,
    instrument: string,
    side: PositionSide,
    entryPrice: number,
    closePrice: number | null,
    realizedPnl: number
  ): Promise<boolean> {
    try {
      const memoryContext =
        this.tradeMemoryContexts.get(tradeId) ||
        (await this.tradeMemory.getOpenTradeContext(tradeId));
      if (!memoryContext) return false;
      if (!closePrice || !Number.isFinite(closePrice)) {
        throw new Error('Closed trade has no valid close price');
      }
      const specification = await this.getInstrumentSpecification(
        accountId,
        apiKey,
        environment,
        instrument
      );
      const profitPips = calculateProfitPips(
        side,
        entryPrice,
        closePrice,
        specification.pipLocation
      );
      await this.tradeMemory.recordOutcome(
        tradeId,
        memoryContext,
        realizedPnl,
        profitPips
      );
      await this.tradeMemory.forgetOpenTrade(tradeId);
      this.tradeMemoryContexts.delete(tradeId);
      return true;
    } catch (error) {
      this.app.logger.error(
        { err: error, tradeId, instrument },
        'Failed to record closed trade in long-term memory'
      );
      return false;
    }
  }

  private async updateOpenTradePrice(
    accountId: string,
    apiKey: string,
    environment: string,
    trade: typeof schema.trades.$inferSelect,
    oandaTrade: OandaTrade
  ): Promise<void> {
    const quote = await this.getExecutableQuote(
      accountId,
      apiKey,
      environment,
      trade.instrument
    );
    const side = trade.direction;
    const currentPrice = getExitPrice(side, quote);
    const brokerPnl = parseFloat(oandaTrade.unrealizedPL || '');
    const fallbackPnl =
      side === 'LONG'
        ? (currentPrice - trade.entryPrice) * trade.units
        : (trade.entryPrice - currentPrice) * trade.units;

    await this.app.db
      .update(schema.trades)
      .set({
        currentPrice,
        pnl: Number.isFinite(brokerPnl) ? brokerPnl : fallbackPnl,
      })
      .where(and(eq(schema.trades.id, trade.id), eq(schema.trades.status, 'open')));

    if (oandaTrade.trailingStopLossOrder) return;
    if (
      !Number.isFinite(TRAILING_STOP_PIPS) ||
      TRAILING_STOP_PIPS <= 0 ||
      !Number.isFinite(TRAILING_STOP_BUFFER_PIPS) ||
      TRAILING_STOP_BUFFER_PIPS < 0
    ) {
      throw new Error('Trailing-stop pip configuration must be valid');
    }
    const specification = await this.getInstrumentSpecification(
      accountId,
      apiKey,
      environment,
      trade.instrument
    );
    if (!Number.isInteger(specification.pipLocation)) {
      throw new Error(`Invalid pip location for ${trade.instrument}`);
    }
    const pipUnit = 10 ** specification.pipLocation;
    const scale = 10 ** specification.displayPrecision;
    const roundDistanceUp = (distance: number) => Math.ceil(distance * scale) / scale;
    const requestedTrailDistance = roundDistanceUp(TRAILING_STOP_PIPS * pipUnit);
    const bufferDistance = roundDistanceUp(TRAILING_STOP_BUFFER_PIPS * pipUnit);
    const spreadDistance = roundDistanceUp(quote.ask - quote.bid);
    const parsedBrokerMinimum = Number.parseFloat(
      specification.minimumTrailingStopDistance || '0'
    );
    const brokerMinimumTrailDistance = roundDistanceUp(
      Number.isFinite(parsedBrokerMinimum) ? parsedBrokerMinimum : 0
    );
    const trailDistance = calculatePositiveTrailDistance(
      side,
      trade.entryPrice,
      currentPrice,
      spreadDistance,
      requestedTrailDistance,
      bufferDistance,
      brokerMinimumTrailDistance
    );
    if (trailDistance === null) return;

    await this.createBrokerTrailingStop(
      accountId,
      apiKey,
      environment,
      trade.oandaTradeId,
      trailDistance,
      specification.displayPrecision
    );
    await this.app.db
      .update(schema.trades)
      .set({
        trailingStopDistance: trailDistance,
      })
      .where(and(eq(schema.trades.id, trade.id), eq(schema.trades.status, 'open')));

    this.app.logger.info(
      {
        userId: this.userId,
        instrument: trade.instrument,
        side,
        trailDistance,
        spreadDistance,
        bufferDistance,
      },
      'Activated broker-hosted positive trailing stop'
    );
  }

  private async reconcileInstrument(
    accountId: string,
    apiKey: string,
    environment: string,
    instrument: string
  ): Promise<void> {
    const trade = await this.app.db.query.trades.findFirst({
      where: and(
        eq(schema.trades.userId, this.userId),
        eq(schema.trades.instrument, instrument),
        eq(schema.trades.status, 'open')
      ),
    });
    if (!trade) return;

    const oandaTrade = await this.getOandaTrade(
      accountId,
      apiKey,
      environment,
      trade.oandaTradeId
    );
    if (!oandaTrade) {
      await this.cancelMissingLocalTrade(trade);
      return;
    }
    if (oandaTrade.state === 'CLOSED') {
      await this.reconcileClosedTrade(
        accountId,
        apiKey,
        environment,
        trade,
        oandaTrade
      );
      return;
    }

    await this.updateOpenTradePrice(accountId, apiKey, environment, trade, oandaTrade);
  }

  async start(): Promise<void> {
    this.app.logger.info(
      { userId: this.userId },
      'Precision strategy trading engine started'
    );

    while (!this.cancelled) {
      try {
        const credentials = await resolveOandaCredentials(this.userId, this.app.db);
        if (!credentials || !credentials.isActive) {
          this.app.logger.warn(
            { userId: this.userId },
            'Credentials inactive, stopping engine'
          );
          break;
        }

        for (
          let offset = 0;
          offset < this.instruments.length;
          offset += INSTRUMENT_BATCH_SIZE
        ) {
          await Promise.all(
            this.instruments
              .slice(offset, offset + INSTRUMENT_BATCH_SIZE)
              .map(async (instrument) => {
                try {
                  await this.refreshInstrumentCandles(
                    credentials.accountId,
                    credentials.apiKey,
                    credentials.environment,
                    instrument,
                    credentials.environment === 'practice'
                  );
                  await this.reconcileInstrument(
                    credentials.accountId,
                    credentials.apiKey,
                    credentials.environment,
                    instrument
                  );
                } catch (error) {
                  this.app.logger.error(
                    { err: error, userId: this.userId, instrument },
                    'Error refreshing strategy candles or reconciling existing trade'
                  );
                }
              })
          );
        }

        if (!this.cancelled) {
          await new Promise((resolve) =>
            setTimeout(resolve, RECONCILIATION_INTERVAL_MS)
          );
        }
      } catch (error) {
        this.app.logger.error(
          { err: error, userId: this.userId },
          'Error in reconciliation engine loop'
        );
        if (!this.cancelled) {
          await new Promise((resolve) =>
            setTimeout(resolve, RECONCILIATION_INTERVAL_MS)
          );
        }
      }
    }

    try {
      const session = await this.app.db.query.tradingSessions.findFirst({
        where: eq(schema.tradingSessions.userId, this.userId),
      });
      if (session) {
        await this.app.db
          .update(schema.tradingSessions)
          .set({ isRunning: false, stoppedAt: new Date() })
          .where(eq(schema.tradingSessions.id, session.id));
      }
    } catch (error) {
      this.app.logger.error(
        { err: error, userId: this.userId },
        'Error stopping session'
      );
    }

    this.app.logger.info({ userId: this.userId }, 'Trading engine stopped');
  }
}
