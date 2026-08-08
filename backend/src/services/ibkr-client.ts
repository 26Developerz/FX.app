import {
  BarSizeSetting,
  EventName,
  IBApi,
  OrderAction,
  OrderType,
  SecType,
  WhatToShow,
  type Contract,
  type Order,
} from '@stoqey/ib';
import { randomUUID } from 'node:crypto';
import type { IBKRConfig } from '../config/ibkr-config.js';
import { DEFAULT_INSTRUMENTS } from '../config/trading-instruments.js';
import dashboard from './dashboard.js';
import { storeLiveMarketTick } from './redis-context-service.js';
import type {
  BrokerState,
  BrokerSubmissionResult,
  OrderIntent,
} from './unified-execution-pipeline.js';

export interface IBKRContract {
  symbol: string;
  secType: SecType.CASH;
  exchange: 'IDEALPRO';
  currency: string;
}

export interface IBKRPrice {
  instrument: string;
  bid: number;
  ask: number;
  spread: number;
}

export interface IBKRStrategyMarketSnapshot {
  instrument: string;
  pair: string;
  oneHourCloses: readonly number[];
  fiveMinuteCandles: readonly IBKRHistoricalBar[];
  bid: number;
  ask: number;
  quoteUpdatedAtMs: number;
}

export interface IBKRAccountSnapshot {
  account: string | null;
  balance: number;
  unrealizedPnl: number;
  realizedPnl: number;
  marginUsed: number;
  marginAvailable: number;
  openTradeCount: number;
}

export interface IBKRRuntimeSnapshot {
  connected: boolean;
  detail: string;
  account: IBKRAccountSnapshot;
  nextValidOrderId: number | null;
  trackedOrderCount: number;
  hydratedInstrumentCount: number;
  totalInstrumentCount: number;
  pendingHydrationRequestCount: number;
  reconciliationEpoch: string;
  accountValuesSynchronized: boolean;
  positionsSynchronized: boolean;
  openOrdersSynchronized: boolean;
}

export interface IBKRPosition {
  account: string;
  instrument: string;
  quantity: number;
  averageCost: number;
}

export interface IBKRHistoricalBar {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IBKRExecution {
  orderId: number | null;
  permanentId: number | null;
  executionId: string | null;
  account: string | null;
  instrument: string;
  side: string | null;
  quantity: number;
  price: number;
  executedAt: string | null;
  liquidation: boolean;
}

export interface IBKRCommission {
  executionId: string | null;
  commission: number;
  currency: string | null;
  realizedPnl: number | null;
}

export interface IBKROrderStatusSnapshot {
  orderId: number;
  status: string;
  filled: number;
  remaining: number;
  averageFillPrice: number;
  permanentId: number | null;
  parentId: number | null;
  lastFillPrice: number | null;
  updatedAt: string;
}

export interface IBKRClientHooks {
  onAccountDiscovered?: (account: string) => Promise<void> | void;
  onSessionIdentified?: (data: {
    nextValidOrderId: number;
    synchronizedAt: string;
  }) => Promise<void> | void;
  onExecution?: (execution: IBKRExecution) => Promise<void> | void;
  onCommission?: (commission: IBKRCommission) => Promise<void> | void;
  onOrderStatus?: (status: IBKROrderStatusSnapshot) => Promise<void> | void;
  onError?: (error: {
    requestId: number;
    code: number;
    message: string;
  }) => Promise<void> | void;
  onStrategyHydrated?: (data: {
    pair: string;
    oneHourBars: IBKRHistoricalBar[];
    fiveMinuteBars: IBKRHistoricalBar[];
  }) => Promise<void> | void;
  onHydrationComplete?: () => Promise<void> | void;
}

export interface IBKRClientRuntimeOptions {
  hydrationRequestDelayMs?: number;
  hydrationRequestTimeoutMs?: number;
  hydrationRetryDelayMs?: number;
  hydrationMaxRetries?: number;
}

export interface IBApiLike {
  readonly isConnected: boolean;
  on(event: string, listener: (...args: any[]) => void): this;
  removeListener(event: string, listener: (...args: any[]) => void): this;
  connect(clientId?: number): this;
  disconnect(): this;
  reqAccountSummary(reqId: number, group: string, tags: string): this;
  reqPositions(): this;
  reqOpenOrders(): this;
  reqMktData(
    reqId: number,
    contract: IBKRContract,
    genericTickList: string | null,
    snapshot: boolean,
    regulatorySnapshot: boolean
  ): this;
  reqHistoricalData(
    reqId: number,
    contract: IBKRContract,
    endDateTime: string | undefined,
    duration: string,
    barSize: string,
    whatToShow: string,
    useRth: number,
    formatDate: number,
    keepUpToDate: boolean
  ): this;
  placeOrder?(id: number, contract: Contract, order: Order): this;
  cancelOrder?(orderId: number): this;
  reqGlobalCancel?(): this;
}

type IBApiConstructor = new (options: {
  host: string;
  port: number;
  maxReqPerSec: number;
}) => IBApiLike;

interface QuoteState {
  bid: number;
  ask: number;
  updatedAtMs: number;
}

const ACCOUNT_REQUEST_ID = 900_001;
const STRATEGY_HYDRATION_REQUEST_START = 6_000;
const HISTORICAL_REQUEST_START = 500_000;
const INFORMATIONAL_CODES = new Set([2104, 2106, 2158]);
const DEFAULT_HYDRATION_REQUEST_DELAY_MS = 1_500;
const DEFAULT_HYDRATION_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_HYDRATION_RETRY_DELAY_MS = 1_500;
const DEFAULT_HYDRATION_MAX_RETRIES = 2;
const ACCEPTED_ORDER_STATUSES = new Set([
  'PendingSubmit',
  'PreSubmitted',
  'Submitted',
  'Filled',
]);

interface PendingBracketSubmission {
  executionAttemptId: string;
  entryOrderId: number;
  orderIds: readonly number[];
  acknowledgedOrderIds: Set<number>;
  resolve: (result: BrokerSubmissionResult) => void;
  timer: NodeJS.Timeout;
}

function unknownSubmissionResult(pending: PendingBracketSubmission): BrokerSubmissionResult {
  return {
    status: 'UNKNOWN',
    executionAttemptId: pending.executionAttemptId,
    brokerOrderId: String(pending.entryOrderId),
    ...(pending.orderIds.length === 3 ? {
      bracketOrderIds: {
        takeProfit: String(pending.orderIds[1]),
        protectiveStop: String(pending.orderIds[2]),
      },
    } : {}),
  };
}

export const macroOneHourCache: Record<string, number[]> = {};
export const microFiveMinuteCache: Record<string, IBKRHistoricalBar[]> = {};
export const apiRequestTracker: Record<number, string> = {};

export function makeForexContract(instrument: string): IBKRContract {
  const compact = instrument.trim().toUpperCase().replace(/[\s/_-]/g, '');
  if (compact.length !== 6) throw new Error(`Invalid FX instrument: ${instrument}`);
  return {
    symbol: compact.slice(0, 3),
    secType: SecType.CASH,
    exchange: 'IDEALPRO',
    currency: compact.slice(3),
  };
}

/**
 * Hydrates the dual-timeframe data inputs used by the high-activity engine.
 */
export async function initializeHighActivityStrategy(
  ibClient: IBApi,
  pair: string,
  reqIdBase: number,
  requestDelayMs = 0
): Promise<void> {
  const [base, quote] = pair.trim().toUpperCase().split('/');
  if (!base || !quote || base.length !== 3 || quote.length !== 3) {
    throw new Error(`Invalid FX pair: ${pair}`);
  }
  const contract = {
    symbol: base,
    secType: SecType.CASH,
    exchange: 'IDEALPRO',
    currency: quote,
  };

  ibClient.reqHistoricalData(
    reqIdBase,
    contract,
    '',
    '1 M',
    BarSizeSetting.HOURS_ONE,
    WhatToShow.MIDPOINT,
    0,
    1,
    false
  );
  if (requestDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, requestDelayMs));
  }
  ibClient.reqHistoricalData(
    reqIdBase + 1,
    contract,
    '',
    '2 D',
    BarSizeSetting.MINUTES_FIVE,
    WhatToShow.MIDPOINT,
    0,
    1,
    false
  );

  dashboard.logExecution(
    `[Strategy Hydration] Dispatched dual-timeframe streams for ${pair}`,
    'INFO'
  );
}

export async function executeSystemHydrationPipeline(
  ibClient: IBApiLike,
  instruments: readonly string[],
  registerRequests: (instrument: string, hourlyRequestId: number) => void,
  requestDelayMs = DEFAULT_HYDRATION_REQUEST_DELAY_MS
): Promise<void> {
  if (!Number.isFinite(requestDelayMs) || requestDelayMs < 0) {
    throw new Error('Hydration request delay must be non-negative');
  }
  dashboard.logExecution('[Strategy Hydration] Starting paced dual-timeframe download', 'INFO');
  for (let index = 0; index < instruments.length; index += 1) {
    const instrument = instruments[index];
    const pair = `${instrument.slice(0, 3)}/${instrument.slice(3)}`;
    const requestId = STRATEGY_HYDRATION_REQUEST_START + index * 2;
    registerRequests(instrument, requestId);
    await initializeHighActivityStrategy(
      ibClient as IBApi,
      pair,
      requestId,
      requestDelayMs
    );
    if (requestDelayMs > 0 && index < instruments.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, requestDelayMs));
    }
  }
}

export class IBKRClient {
  private api: IBApiLike | null = null;
  private connectPromise: Promise<void> | null = null;
  private connected = false;
  private reconnectEnabled = true;
  private lastError: string | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private hydrationDispatchPromise: Promise<void> = Promise.resolve();
  private marketDataStarted = false;
  private nextValidOrderId: number | null = null;
  private reconciliationEpoch = randomUUID();
  private accountValuesSynchronized = false;
  private positionsSynchronized = false;
  private openOrdersSynchronized = false;
  private accountValuesUpdatedAtMs = 0;
  private hookQueue: Promise<void> = Promise.resolve();
  private nextHistoricalRequestId = HISTORICAL_REQUEST_START;
  private readonly requestInstruments = new Map<number, string>();
  private readonly quotes = new Map<string, QuoteState>();
  private readonly accountValues = new Map<string, number>();
  private readonly positions = new Map<string, IBKRPosition>();
  private readonly orderStatuses = new Map<number, IBKROrderStatusSnapshot>();
  private readonly discoveredAccounts = new Set<string>();
  private readonly historicalRequests = new Map<number, {
    bars: IBKRHistoricalBar[];
    resolve: (bars: IBKRHistoricalBar[]) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }>();
  private readonly strategyHydrationRequests = new Map<number, {
    instrument: string;
    timeframe: 'oneHour' | 'fiveMinute';
    bars: IBKRHistoricalBar[];
    attempts: number;
    timer: NodeJS.Timeout;
  }>();
  private readonly strategyBars = new Map<string, {
    oneHour?: IBKRHistoricalBar[];
    fiveMinute?: IBKRHistoricalBar[];
  }>();
  private readonly hydratedInstruments = new Set<string>();
  private readonly pendingSubmissions = new Map<number, PendingBracketSubmission>();

  constructor(
    private readonly config: IBKRConfig,
    private readonly apiFactory?: () => IBApiLike,
    private readonly hooks: IBKRClientHooks = {},
    private readonly runtimeOptions: IBKRClientRuntimeOptions = {}
  ) {}

  get status(): { connected: boolean; detail: string } {
    return {
      connected: this.connected && Boolean(this.api?.isConnected),
      detail: this.lastError || (this.connected ? 'IBKR TWS/Gateway connected' : 'IBKR TWS/Gateway disconnected'),
    };
  }

  async connect(): Promise<void> {
    if (this.connected && this.api?.isConnected) return;
    if (this.connectPromise) return this.connectPromise;

    this.reconnectEnabled = true;
    this.connectPromise = this.openConnection().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  disconnect(): void {
    this.reconnectEnabled = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.clearStrategyHydrationRequests();
    for (const request of this.historicalRequests.values()) {
      clearTimeout(request.timer);
      request.reject(new Error('IBKR disconnected before historical data completed'));
    }
    this.historicalRequests.clear();
    this.connected = false;
    this.marketDataStarted = false;
    this.nextValidOrderId = null;
    this.accountValuesSynchronized = false;
    this.positionsSynchronized = false;
    this.openOrdersSynchronized = false;
    this.resolvePendingSubmissionsUnknown();
    this.api?.disconnect();
  }

  async submitBracket(
    intent: OrderIntent,
    acknowledgementTimeoutMs = 5_000,
    executionAttemptId = randomUUID()
  ): Promise<BrokerSubmissionResult> {
    if (this.config.expectedAccountClass !== 'LIVE' || !this.config.tradingEnabled) {
      throw new Error('IBKR LIVE transmission is not operationally enabled');
    }
    if (!this.config.expectedLiveAccountId) throw new Error('IBKR LIVE account is not configured');
    if (!Number.isSafeInteger(intent.quantity) || intent.quantity <= 0) {
      throw new Error('IBKR order quantity must be a positive integer');
    }
    if (!Number.isFinite(acknowledgementTimeoutMs) || acknowledgementTimeoutMs <= 0) {
      throw new Error('IBKR acknowledgement timeout must be positive');
    }
    const api = this.requireConnected();
    if (!api.placeOrder) throw new Error('IBKR placeOrder transport is unavailable');
    if (this.nextValidOrderId === null) throw new Error('IBKR nextValidId is not synchronized');

    const entryOrderId = this.nextValidOrderId;
    const takeProfitOrderId = entryOrderId + 1;
    const trailingStopOrderId = entryOrderId + 2;
    this.nextValidOrderId += 3;
    const contract = makeForexContract(intent.pair) as Contract;
    const exitAction = intent.side === 'BUY' ? OrderAction.SELL : OrderAction.BUY;
    const common = {
      account: this.config.expectedLiveAccountId,
      totalQuantity: intent.quantity,
      orderRef: intent.intentId,
    };
    const entry: Order = {
      ...common,
      orderId: entryOrderId,
      action: intent.side === 'BUY' ? OrderAction.BUY : OrderAction.SELL,
      orderType: OrderType.MKT,
      transmit: false,
    };
    const takeProfit: Order = {
      ...common,
      orderId: takeProfitOrderId,
      action: exitAction,
      orderType: OrderType.LMT,
      lmtPrice: intent.exitPlan.takeProfitPrice,
      parentId: entryOrderId,
      transmit: false,
    };
    const trailingStop: Order = {
      ...common,
      orderId: trailingStopOrderId,
      action: exitAction,
      orderType: OrderType.TRAIL,
      auxPrice: intent.exitPlan.trailingAmount,
      parentId: entryOrderId,
      transmit: true,
    };

    const acknowledgement = new Promise<BrokerSubmissionResult>((resolve) => {
      const orderIds = [entryOrderId, takeProfitOrderId, trailingStopOrderId] as const;
      const timer = setTimeout(() => {
        this.settlePendingSubmission(pending, unknownSubmissionResult(pending));
      }, acknowledgementTimeoutMs);
      const pending: PendingBracketSubmission = {
        executionAttemptId,
        entryOrderId,
        orderIds,
        acknowledgedOrderIds: new Set(),
        resolve,
        timer,
      };
      for (const orderId of orderIds) this.pendingSubmissions.set(orderId, pending);
    });
    try {
      api.placeOrder(entryOrderId, contract, entry);
      api.placeOrder(takeProfitOrderId, contract, takeProfit);
      api.placeOrder(trailingStopOrderId, contract, trailingStop);
    } catch (error) {
      const pending = this.pendingSubmissions.get(entryOrderId);
      if (pending) this.removePendingSubmission(pending);
      throw error;
    }
    return acknowledgement;
  }

  async closePosition(input: {
    instrument: string;
    positionQuantity: number;
    closeIntentId: string;
  }, acknowledgementTimeoutMs = 5_000, executionAttemptId = randomUUID()): Promise<BrokerSubmissionResult> {
    if (this.config.expectedAccountClass !== 'LIVE' || !this.config.tradingEnabled) {
      throw new Error('IBKR LIVE protective transmission is not operationally enabled');
    }
    if (!this.config.expectedLiveAccountId) throw new Error('IBKR LIVE account is not configured');
    if (!Number.isFinite(input.positionQuantity) || input.positionQuantity === 0) {
      throw new Error('IBKR protective close requires a non-zero position');
    }
    if (!input.closeIntentId.trim()) throw new Error('IBKR close intent ID is required');
    if (!Number.isFinite(acknowledgementTimeoutMs) || acknowledgementTimeoutMs <= 0) {
      throw new Error('IBKR acknowledgement timeout must be positive');
    }
    const api = this.requireConnected();
    if (!api.placeOrder) throw new Error('IBKR placeOrder transport is unavailable');
    if (this.nextValidOrderId === null) throw new Error('IBKR nextValidId is not synchronized');
    const orderId = this.nextValidOrderId;
    this.nextValidOrderId += 1;
    const contract = makeForexContract(input.instrument) as Contract;
    const order: Order = {
      orderId,
      account: this.config.expectedLiveAccountId,
      action: input.positionQuantity > 0 ? OrderAction.SELL : OrderAction.BUY,
      totalQuantity: Math.abs(input.positionQuantity),
      orderType: OrderType.MKT,
      orderRef: input.closeIntentId,
      transmit: true,
    };
    const acknowledgement = new Promise<BrokerSubmissionResult>((resolve) => {
      const orderIds = [orderId] as const;
      const timer = setTimeout(() => {
        this.settlePendingSubmission(pending, unknownSubmissionResult(pending));
      }, acknowledgementTimeoutMs);
      const pending: PendingBracketSubmission = {
        executionAttemptId,
        entryOrderId: orderId,
        orderIds,
        acknowledgedOrderIds: new Set(),
        resolve,
        timer,
      };
      this.pendingSubmissions.set(orderId, pending);
    });
    try {
      api.placeOrder(orderId, contract, order);
    } catch (error) {
      const pending = this.pendingSubmissions.get(orderId);
      if (pending) this.removePendingSubmission(pending);
      throw error;
    }
    return acknowledgement;
  }

  cancelOrder(orderId: number): void {
    if (!Number.isSafeInteger(orderId) || orderId < 0) {
      throw new Error('IBKR cancellation order ID is invalid');
    }
    const api = this.requireConnected();
    if (!api.cancelOrder) throw new Error('IBKR cancelOrder transport is unavailable');
    api.cancelOrder(orderId);
  }

  cancelAllOrders(): void {
    const api = this.requireConnected();
    if (!api.reqGlobalCancel) throw new Error('IBKR global cancellation transport is unavailable');
    api.reqGlobalCancel();
  }

  getPrices(): IBKRPrice[] {
    return DEFAULT_INSTRUMENTS.flatMap((instrument) => {
      const quote = this.quotes.get(instrument);
      if (!quote || quote.bid <= 0 || quote.ask <= 0) return [];
      const pipSize = instrument.endsWith('JPY') ? 0.01 : 0.0001;
      return [{
        instrument,
        bid: quote.bid,
        ask: quote.ask,
        spread: (quote.ask - quote.bid) / pipSize,
      }];
    });
  }

  getStrategyMarketSnapshots(): IBKRStrategyMarketSnapshot[] {
    return DEFAULT_INSTRUMENTS.flatMap((instrument) => {
      const bars = this.strategyBars.get(instrument);
      const quote = this.quotes.get(instrument);
      if (!bars?.oneHour || !bars.fiveMinute || !quote || quote.bid <= 0 || quote.ask < quote.bid) {
        return [];
      }
      return [{
        instrument,
        pair: `${instrument.slice(0, 3)}/${instrument.slice(3)}`,
        oneHourCloses: Object.freeze(bars.oneHour.map((bar) => bar.close)),
        fiveMinuteCandles: Object.freeze(bars.fiveMinute.map((bar) => Object.freeze({ ...bar }))),
        bid: quote.bid,
        ask: quote.ask,
        quoteUpdatedAtMs: quote.updatedAtMs,
      }];
    });
  }

  getAccountSnapshot(): IBKRAccountSnapshot {
    return {
      account: this.config.expectedLiveAccountId,
      balance: this.accountValues.get('NetLiquidation') || 0,
      unrealizedPnl: this.accountValues.get('UnrealizedPnL') || 0,
      realizedPnl: this.accountValues.get('RealizedPnL') || 0,
      marginUsed: this.accountValues.get('InitMarginReq') || 0,
      marginAvailable: this.accountValues.get('AvailableFunds') || 0,
      openTradeCount: [...this.positions.values()].filter((position) => position.quantity !== 0).length,
    };
  }

  getRuntimeSnapshot(): IBKRRuntimeSnapshot {
    return {
      ...this.status,
      account: this.getAccountSnapshot(),
      nextValidOrderId: this.nextValidOrderId,
      trackedOrderCount: this.orderStatuses.size,
      hydratedInstrumentCount: this.hydratedInstruments.size,
      totalInstrumentCount: DEFAULT_INSTRUMENTS.length,
      pendingHydrationRequestCount: this.strategyHydrationRequests.size,
      reconciliationEpoch: this.reconciliationEpoch,
      accountValuesSynchronized: this.accountValuesSynchronized,
      positionsSynchronized: this.positionsSynchronized,
      openOrdersSynchronized: this.openOrdersSynchronized,
    };
  }

  getBrokerState(instrument: string): BrokerState {
    const compact = instrument.trim().toUpperCase().replace(/[\s/_-]/g, '');
    const quote = this.quotes.get(compact);
    let currentPositionNotionalUsd = 0;
    for (const position of this.positions.values()) {
      if (position.quantity === 0) continue;
      const positionQuote = this.quotes.get(position.instrument);
      if (!positionQuote || positionQuote.bid <= 0 || positionQuote.ask <= 0) {
        currentPositionNotionalUsd = Number.POSITIVE_INFINITY;
        break;
      }
      currentPositionNotionalUsd += Math.abs(
        position.quantity * ((positionQuote.bid + positionQuote.ask) / 2)
      );
    }
    const activeStatuses = new Set(['PendingSubmit', 'PreSubmitted', 'Submitted', 'PendingCancel']);
    const openOrderCount = [...this.orderStatuses.values()]
      .filter((order) => activeStatuses.has(order.status)).length;
    const fullyReconciled = this.accountValuesSynchronized &&
      this.positionsSynchronized && this.openOrdersSynchronized;
    return {
      connectedAccountId: this.config.expectedLiveAccountId || '',
      accountClass: this.config.expectedAccountClass,
      currentPositionNotionalUsd,
      dailyLossUsd: Math.max(0, -(this.accountValues.get('RealizedPnL') || 0)),
      openOrderCount,
      unresolvedOpenOrderMismatch: !this.openOrdersSynchronized,
      reconciliationEpoch: this.reconciliationEpoch,
      positionsReconciliationEpoch: this.positionsSynchronized ? this.reconciliationEpoch : '',
      openOrdersReconciliationEpoch: this.openOrdersSynchronized ? this.reconciliationEpoch : '',
      unresolvedCallbackGaps: !fullyReconciled,
      accountValuesUpdatedAtMs: this.accountValuesUpdatedAtMs,
      accountValuesMaxAgeMs: 30_000,
      quoteUpdatedAtMs: quote?.updatedAtMs || 0,
      quoteMaxAgeMs: 2_000,
      nextValidIdSynchronized: this.nextValidOrderId !== null,
      marketDataHealthy: Boolean(quote && quote.bid > 0 && quote.ask >= quote.bid),
      cancellationPathHealthy: this.status.connected,
      killSwitchActive: process.env.TRADING_KILL_SWITCH !== 'false',
    };
  }

  getPositions(): IBKRPosition[] {
    return [...this.positions.values()];
  }

  getOrderStatuses(): IBKROrderStatusSnapshot[] {
    return [...this.orderStatuses.values()];
  }

  requestHistoricalData(
    instrument: string,
    duration = '1 W',
    barSize = '1 hour'
  ): Promise<IBKRHistoricalBar[]> {
    const normalizedBarSize = barSize.trim().toLowerCase();
    if (normalizedBarSize !== BarSizeSetting.HOURS_ONE &&
        normalizedBarSize !== BarSizeSetting.MINUTES_FIVE) {
      throw new Error(
        `Unsupported historical bar size: ${barSize}; only 1 hour and 5 mins are allowed`
      );
    }
    const api = this.requireConnected();
    const requestId = this.nextHistoricalRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.historicalRequests.delete(requestId);
        reject(new Error(`IBKR historical data timed out for ${instrument}`));
      }, this.config.connectionTimeoutMs);
      this.historicalRequests.set(requestId, { bars: [], resolve, reject, timer });
      api.reqHistoricalData(
        requestId,
        makeForexContract(instrument),
        undefined,
        duration,
        barSize,
        'MIDPOINT',
        0,
        1,
        false
      );
    });
  }

  async awaitPersistence(): Promise<void> {
    await this.hookQueue;
  }

  async awaitHydrationDispatch(): Promise<void> {
    await this.hydrationDispatchPromise;
  }

  private async openConnection(): Promise<void> {
    if (!this.api) {
      if (this.apiFactory) {
        this.api = this.apiFactory();
        this.registerListeners(this.api);
      } else {
      const packageName = '@stoqey/ib';
      let module: { IBApi?: IBApiConstructor; default?: IBApiConstructor };
      try {
        module = await import(packageName);
      } catch {
        throw new Error('IBKR client package is unavailable; install @stoqey/ib in backend');
      }
      const Api = module.IBApi || module.default;
      if (!Api) throw new Error('IBKR client package did not export IBApi');
      this.api = new Api({
        host: this.config.host,
        port: this.config.port,
        maxReqPerSec: 40,
      });
      this.registerListeners(this.api);
      }
    }

    const api = this.api;
    await new Promise<void>((resolve, reject) => {
      const onConnected = () => {
        cleanup();
        resolve();
      };
      const cleanup = () => {
        clearTimeout(timer);
        api.removeListener('connected', onConnected);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`IBKR connection timed out at ${this.config.host}:${this.config.port}`));
      }, this.config.connectionTimeoutMs);
      api.on('connected', onConnected);
      try {
        api.connect(this.config.clientId);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  private registerListeners(api: IBApiLike): void {
    api.on(EventName.nextValidId, (nextValidOrderId: number) => {
      if (!Number.isSafeInteger(nextValidOrderId) || nextValidOrderId < 0) return;
      this.nextValidOrderId = nextValidOrderId;
      this.runHook('session identity', () => this.hooks.onSessionIdentified?.({
        nextValidOrderId,
        synchronizedAt: new Date().toISOString(),
      }));
    });
    api.on(EventName.orderStatus, (
      orderId: number,
      status: unknown,
      filled: number,
      remaining: number,
      averageFillPrice: number,
      permanentId?: number,
      parentId?: number,
      lastFillPrice?: number
    ) => {
      if (!Number.isSafeInteger(orderId) || orderId < 0) return;
      const next = {
        orderId,
        status: String(status),
        filled: Number.isFinite(filled) ? filled : 0,
        remaining: Number.isFinite(remaining) ? remaining : 0,
        averageFillPrice: Number.isFinite(averageFillPrice) ? averageFillPrice : 0,
        permanentId: Number.isSafeInteger(permanentId) ? permanentId! : null,
        parentId: Number.isSafeInteger(parentId) ? parentId! : null,
        lastFillPrice: Number.isFinite(lastFillPrice) ? lastFillPrice! : null,
        updatedAt: new Date().toISOString(),
      } satisfies IBKROrderStatusSnapshot;
      const previous = this.orderStatuses.get(orderId);
      if (
        previous?.status === next.status &&
        previous.filled === next.filled &&
        previous.remaining === next.remaining &&
        previous.averageFillPrice === next.averageFillPrice &&
        previous.permanentId === next.permanentId &&
        previous.parentId === next.parentId &&
        previous.lastFillPrice === next.lastFillPrice
      ) return;
      this.orderStatuses.set(orderId, next);
      const pending = this.pendingSubmissions.get(orderId);
      if (pending) {
        if (!ACCEPTED_ORDER_STATUSES.has(next.status)) {
          this.settlePendingSubmission(pending, unknownSubmissionResult(pending));
        } else {
          pending.acknowledgedOrderIds.add(orderId);
          if (pending.acknowledgedOrderIds.size === pending.orderIds.length) {
            this.settlePendingSubmission(pending, {
              status: 'ACKNOWLEDGED',
              brokerOrderId: String(pending.entryOrderId),
              ...(pending.orderIds.length === 3 ? {
                bracketOrderIds: {
                  takeProfit: String(pending.orderIds[1]),
                  protectiveStop: String(pending.orderIds[2]),
                },
              } : {}),
            });
          }
        }
      }
      this.runHook('order status', () => this.hooks.onOrderStatus?.(next));
    });
    api.on(EventName.connected, () => {
      this.connected = true;
      this.lastError = null;
      this.reconciliationEpoch = randomUUID();
      this.accountValuesSynchronized = false;
      this.positionsSynchronized = false;
      this.openOrdersSynchronized = false;
      this.positions.clear();
      this.orderStatuses.clear();
      this.requestAccountState();
      this.hydrationDispatchPromise = this.initializeHighActivityStrategies(api);
      void this.hydrationDispatchPromise.catch((error) => {
        this.lastError = `IBKR hydration dispatch failed: ${
          error instanceof Error ? error.message : String(error)
        }`;
      });
    });
    api.on('disconnected', () => {
      this.connected = false;
      this.marketDataStarted = false;
      this.accountValuesSynchronized = false;
      this.positionsSynchronized = false;
      this.openOrdersSynchronized = false;
      this.resolvePendingSubmissionsUnknown();
      if (this.reconnectEnabled) this.scheduleReconnect();
    });
    api.on('error', (
      event: number | Error,
      eventCode?: number,
      eventMessageOrRequestId?: string | number
    ) => {
      const requestId = typeof event === 'number'
        ? event
        : typeof eventMessageOrRequestId === 'number'
          ? eventMessageOrRequestId
          : -1;
      const code = typeof eventCode === 'number' ? eventCode : 0;
      const message = typeof event === 'number'
        ? typeof eventMessageOrRequestId === 'string'
          ? eventMessageOrRequestId
          : 'Unknown IBKR error'
        : event.message;
      if (INFORMATIONAL_CODES.has(Number(code))) return;
      this.lastError = `IBKR ${code || 'error'}${requestId >= 0 ? ` on request ${requestId}` : ''}: ${message}`;
      this.runHook('error', () => this.hooks.onError?.({ requestId, code, message }));
      const pendingSubmission = this.pendingSubmissions.get(requestId);
      if (pendingSubmission) {
        this.settlePendingSubmission(
          pendingSubmission,
          unknownSubmissionResult(pendingSubmission)
        );
      }
      const historical = this.historicalRequests.get(requestId);
      if (historical) {
        clearTimeout(historical.timer);
        historical.reject(new Error(this.lastError));
        this.historicalRequests.delete(requestId);
      }
      if (this.strategyHydrationRequests.has(requestId)) {
        this.handleStrategyHydrationFailure(requestId, this.lastError);
      }
    });
    api.on('tickPrice', (requestId: number, tickType: number, price: number) => {
      const instrument = this.requestInstruments.get(requestId);
      if (!instrument || !Number.isFinite(price) || price <= 0) return;
      const quote = this.quotes.get(instrument) || { bid: 0, ask: 0, updatedAtMs: 0 };
      if (tickType === 1) quote.bid = price;
      if (tickType === 2) quote.ask = price;
      quote.updatedAtMs = Date.now();
      this.quotes.set(instrument, quote);
      void storeLiveMarketTick(instrument, tickType, price);
    });
    api.on('accountSummary', (
      _requestId: number,
      account: string,
      tag: string,
      value: string
    ) => {
      if (this.config.expectedLiveAccountId && account !== this.config.expectedLiveAccountId) return;
      if (tag === 'NetLiquidation' && account && !this.discoveredAccounts.has(account)) {
        this.discoveredAccounts.add(account);
        this.runHook('account identity', () => this.hooks.onAccountDiscovered?.(account));
      }
      const numericValue = Number(value);
      if (Number.isFinite(numericValue)) {
        this.accountValues.set(tag, numericValue);
        this.accountValuesUpdatedAtMs = Date.now();
      }
    });
    api.on(EventName.accountSummaryEnd, () => {
      this.accountValuesSynchronized = true;
      this.accountValuesUpdatedAtMs = Date.now();
    });
    api.on('position', (
      account: string,
      contract: { symbol?: string; currency?: string; secType?: string },
      quantity: number,
      averageCost = 0
    ) => {
      if (contract.secType !== 'CASH' || !contract.symbol || !contract.currency) return;
      if (this.config.expectedLiveAccountId && account !== this.config.expectedLiveAccountId) return;
      const instrument = `${contract.symbol}${contract.currency}`.toUpperCase();
      this.positions.set(`${account}:${instrument}`, {
        account,
        instrument,
        quantity,
        averageCost,
      });
    });
    api.on(EventName.positionEnd, () => {
      this.positionsSynchronized = true;
    });
    api.on(EventName.openOrderEnd, () => {
      this.openOrdersSynchronized = true;
    });
    api.on('execDetails', (
      _requestId: number,
      contract: { symbol?: string; currency?: string; secType?: string },
      execution: {
        orderId?: number;
        permId?: number;
        execId?: string;
        acctNumber?: string;
        side?: string;
        shares?: number;
        price?: number;
        time?: string;
        liquidation?: number;
      }
    ) => {
      if (contract.secType !== 'CASH' || !contract.symbol || !contract.currency) return;
      this.runHook('execution', () => this.hooks.onExecution?.({
        orderId: execution.orderId ?? null,
        permanentId: execution.permId ?? null,
        executionId: execution.execId ?? null,
        account: execution.acctNumber ?? null,
        instrument: `${contract.symbol}${contract.currency}`.toUpperCase(),
        side: execution.side ?? null,
        quantity: Number(execution.shares) || 0,
        price: Number(execution.price) || 0,
        executedAt: execution.time ?? null,
        liquidation: execution.liquidation === 1,
      }));
    });
    api.on('commissionReport', (report: {
      execId?: string;
      commission?: number;
      currency?: string;
      realizedPNL?: number;
    }) => {
      this.runHook('commission', () => this.hooks.onCommission?.({
        executionId: report.execId ?? null,
        commission: Number(report.commission) || 0,
        currency: report.currency ?? null,
        realizedPnl: Number.isFinite(report.realizedPNL) ? Number(report.realizedPNL) : null,
      }));
    });
    api.on(EventName.historicalData, (
      requestId: number,
      timestamp: string,
      open: number,
      high: number,
      low: number,
      close: number,
      volume: number
    ) => {
      if (timestamp.startsWith('finished')) {
        this.completeHistoricalRequest(requestId);
        return;
      }
      const bar = {
        timestamp,
        open,
        high,
        low,
        close,
        volume,
      };
      this.historicalRequests.get(requestId)?.bars.push(bar);
      this.strategyHydrationRequests.get(requestId)?.bars.push(bar);
    });
  }

  private resolvePendingSubmissionsUnknown(): void {
    for (const pending of new Set(this.pendingSubmissions.values())) {
      this.settlePendingSubmission(pending, unknownSubmissionResult(pending));
    }
  }

  private removePendingSubmission(pending: PendingBracketSubmission): void {
    clearTimeout(pending.timer);
    for (const orderId of pending.orderIds) this.pendingSubmissions.delete(orderId);
  }

  private settlePendingSubmission(
    pending: PendingBracketSubmission,
    result: BrokerSubmissionResult
  ): void {
    this.removePendingSubmission(pending);
    pending.resolve(result);
  }

  private completeHistoricalRequest(requestId: number): void {
    delete apiRequestTracker[requestId];
    const request = this.historicalRequests.get(requestId);
    if (request) {
      clearTimeout(request.timer);
      request.resolve(request.bars);
      this.historicalRequests.delete(requestId);
    }

    const hydration = this.strategyHydrationRequests.get(requestId);
    if (!hydration) return;
    clearTimeout(hydration.timer);
    const pairBars = this.strategyBars.get(hydration.instrument) || {};
    pairBars[hydration.timeframe] = hydration.bars;
    this.strategyBars.set(hydration.instrument, pairBars);
    this.strategyHydrationRequests.delete(requestId);
    if (pairBars.oneHour && pairBars.fiveMinute) {
      const pair = `${hydration.instrument.slice(0, 3)}/${hydration.instrument.slice(3)}`;
      macroOneHourCache[pair] = pairBars.oneHour.map((bar) => bar.close);
      microFiveMinuteCache[pair] = pairBars.fiveMinute.map((bar) => ({ ...bar }));
      this.hydratedInstruments.add(hydration.instrument);
      if (this.hydratedInstruments.size === DEFAULT_INSTRUMENTS.length) {
        for (const instrument of DEFAULT_INSTRUMENTS) {
          const hydratedBars = this.strategyBars.get(instrument);
          if (!hydratedBars?.oneHour || !hydratedBars.fiveMinute) continue;
          this.runHook('strategy hydration', () => this.hooks.onStrategyHydrated?.({
            pair: `${instrument.slice(0, 3)}/${instrument.slice(3)}`,
            oneHourBars: hydratedBars.oneHour!,
            fiveMinuteBars: hydratedBars.fiveMinute!,
          }));
        }
        this.startMarketData();
        this.lastError = null;
        dashboard.logExecution(
          '[Strategy Hydration] All hourly and five-minute caches synchronized',
          'SUCCESS'
        );
        this.runHook('hydration complete', () => this.hooks.onHydrationComplete?.());
      }
    }
  }

  private requestAccountState(): void {
    const api = this.requireConnected();
    api.reqAccountSummary(
      ACCOUNT_REQUEST_ID,
      this.config.expectedLiveAccountId || 'All',
      'NetLiquidation,UnrealizedPnL,RealizedPnL,InitMarginReq,AvailableFunds'
    );
    api.reqPositions();
    api.reqOpenOrders();
  }

  private startMarketData(): void {
    if (this.marketDataStarted) return;
    const api = this.requireConnected();
    this.marketDataStarted = true;
    DEFAULT_INSTRUMENTS.forEach((instrument, index) => {
      const requestId = index + 1;
      this.requestInstruments.set(requestId, instrument);
      api.reqMktData(requestId, makeForexContract(instrument), null, false, false);
    });
  }

  private async initializeHighActivityStrategies(api: IBApiLike): Promise<void> {
    this.hydratedInstruments.clear();
    this.clearStrategyHydrationRequests();
    await executeSystemHydrationPipeline(api, DEFAULT_INSTRUMENTS, (instrument, requestId) => {
      const pair = `${instrument.slice(0, 3)}/${instrument.slice(3)}`;
      this.strategyBars.delete(instrument);
      macroOneHourCache[pair] = [];
      microFiveMinuteCache[pair] = [];
      this.strategyHydrationRequests.set(requestId, {
        instrument,
        timeframe: 'oneHour',
        bars: [],
        attempts: 1,
        timer: this.createStrategyHydrationTimer(requestId),
      });
      this.strategyHydrationRequests.set(requestId + 1, {
        instrument,
        timeframe: 'fiveMinute',
        bars: [],
        attempts: 1,
        timer: this.createStrategyHydrationTimer(requestId + 1),
      });
      apiRequestTracker[requestId] = `${pair}:1HR`;
      apiRequestTracker[requestId + 1] = `${pair}:5MIN`;
    }, this.runtimeOptions.hydrationRequestDelayMs ?? DEFAULT_HYDRATION_REQUEST_DELAY_MS);
  }

  private createStrategyHydrationTimer(requestId: number): NodeJS.Timeout {
    const timeoutMs = this.runtimeOptions.hydrationRequestTimeoutMs
      ?? Math.max(this.config.connectionTimeoutMs, DEFAULT_HYDRATION_REQUEST_TIMEOUT_MS);
    const timer = setTimeout(() => {
      this.handleStrategyHydrationFailure(
        requestId,
        `IBKR strategy hydration timed out on request ${requestId}`
      );
    }, timeoutMs);
    timer.unref();
    return timer;
  }

  private handleStrategyHydrationFailure(requestId: number, message: string): void {
    const request = this.strategyHydrationRequests.get(requestId);
    if (!request) return;
    clearTimeout(request.timer);

    const maxRetries = this.runtimeOptions.hydrationMaxRetries
      ?? DEFAULT_HYDRATION_MAX_RETRIES;
    if (request.attempts <= maxRetries && this.connected && this.api?.isConnected) {
      const retryDelayMs = this.runtimeOptions.hydrationRetryDelayMs
        ?? DEFAULT_HYDRATION_RETRY_DELAY_MS;
      dashboard.logExecution(
        `[Strategy Hydration] Retrying ${apiRequestTracker[requestId] || requestId} after: ${message}`,
        'WARN'
      );
      request.timer = setTimeout(() => this.retryStrategyHydrationRequest(requestId), retryDelayMs);
      request.timer.unref();
      return;
    }

    this.lastError = `IBKR strategy hydration failed: ${message}`;
    dashboard.logExecution(this.lastError, 'ERROR');
    this.clearStrategyHydrationRequests();
  }

  private retryStrategyHydrationRequest(requestId: number): void {
    const request = this.strategyHydrationRequests.get(requestId);
    if (!request) return;
    if (!this.connected || !this.api?.isConnected) {
      this.handleStrategyHydrationFailure(requestId, 'IBKR disconnected before hydration retry');
      return;
    }

    request.attempts += 1;
    request.bars = [];
    request.timer = this.createStrategyHydrationTimer(requestId);
    this.api.reqHistoricalData(
      requestId,
      makeForexContract(request.instrument),
      '',
      request.timeframe === 'oneHour' ? '1 M' : '2 D',
      request.timeframe === 'oneHour' ? BarSizeSetting.HOURS_ONE : BarSizeSetting.MINUTES_FIVE,
      WhatToShow.MIDPOINT,
      0,
      1,
      false
    );
  }

  private clearStrategyHydrationRequests(): void {
    for (const request of this.strategyHydrationRequests.values()) {
      clearTimeout(request.timer);
    }
    this.strategyHydrationRequests.clear();
    for (const requestId of Object.keys(apiRequestTracker)) {
      delete apiRequestTracker[Number(requestId)];
    }
  }

  private runHook(name: string, callback: () => Promise<void> | void | undefined): void {
    this.hookQueue = this.hookQueue
      .then(() => callback())
      .catch((error) => {
        this.lastError = `IBKR ${name} persistence failed: ${
          error instanceof Error ? error.message : String(error)
        }`;
      });
  }

  private scheduleReconnect(): void {
    if (!this.reconnectEnabled || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch((error) => {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.scheduleReconnect();
      });
    }, 5_000);
    this.reconnectTimer.unref();
  }

  private requireConnected(): IBApiLike {
    if (!this.connected || !this.api?.isConnected) {
      throw new Error('IBKR TWS/Gateway is not connected');
    }
    return this.api;
  }
}