import { describe, expect, test } from 'bun:test';
import { getIBKRConfig } from '../src/config/ibkr-config';
import { DEFAULT_INSTRUMENTS } from '../src/config/trading-instruments';
import { ChromaMemoryHub } from '../src/services/chroma-memory-hub';
import {
  apiRequestTracker,
  IBKRClient,
  macroOneHourCache,
  makeForexContract,
  microFiveMinuteCache,
  type IBApiLike,
  type IBKRContract,
} from '../src/services/ibkr-client';

class FakeIBApi implements IBApiLike {
  isConnected = false;
  readonly marketDataRequests: Array<{ requestId: number; contract: IBKRContract }> = [];
  readonly historicalDataRequests: Array<{
    requestId: number;
    contract: IBKRContract;
    endDateTime: string | undefined;
    duration: string;
    barSize: string;
    whatToShow: string;
    useRth: number;
    formatDate: number;
    keepUpToDate: boolean;
  }> = [];
  positions = [{ instrument: 'EURUSD', quantity: 10_000, averageCost: 1.08 }];
  private readonly listeners = new Map<string, Array<(...args: any[]) => void>>();

  on(event: string, listener: (...args: any[]) => void): this {
    const listeners = this.listeners.get(event) || [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  removeListener(event: string, listener: (...args: any[]) => void): this {
    const listeners = this.listeners.get(event) || [];
    this.listeners.set(event, listeners.filter((candidate) => candidate !== listener));
    return this;
  }

  emit(event: string, ...args: any[]): void {
    [...(this.listeners.get(event) || [])].forEach((listener) => listener(...args));
  }

  connect(): this {
    this.isConnected = true;
    queueMicrotask(() => {
      this.emit('connected');
    });
    return this;
  }

  disconnect(): this {
    this.isConnected = false;
    this.emit('disconnected');
    return this;
  }

  reqAccountSummary(requestId: number): this {
    this.emit('accountSummary', requestId, 'DU123456', 'NetLiquidation', '25000', 'USD');
    this.emit('accountSummary', requestId, 'DU123456', 'AvailableFunds', '20000', 'USD');
    this.emit('accountSummaryEnd', requestId);
    return this;
  }

  reqPositions(): this {
    for (const position of this.positions) {
      this.emit(
        'position',
        'DU123456',
        makeForexContract(position.instrument),
        position.quantity,
        position.averageCost
      );
    }
    this.emit('positionEnd');
    return this;
  }

  reqOpenOrders(): this {
    this.emit('openOrderEnd');
    return this;
  }

  reqMktData(
    requestId: number,
    contract: IBKRContract,
    _ticks: string | null,
    _snapshot: boolean,
    _regulatorySnapshot: boolean
  ): this {
    this.marketDataRequests.push({ requestId, contract });
    return this;
  }

  reqHistoricalData(
    requestId: number,
    contract: IBKRContract,
    endDateTime: string | undefined,
    duration: string,
    barSize: string,
    whatToShow: string,
    useRth: number,
    formatDate: number,
    keepUpToDate: boolean
  ): this {
    this.historicalDataRequests.push({
      requestId,
      contract,
      endDateTime,
      duration,
      barSize,
      whatToShow,
      useRth,
      formatDate,
      keepUpToDate,
    });
    return this;
  }
}

describe('IBKR production context', () => {
  const nonLiveConfig = getIBKRConfig({
    IBKR_EXPECTED_ACCOUNT_CLASS: 'NON_LIVE',
    IBKR_PORT: '7497',
    IBKR_ACCOUNT: 'DU123456',
  });

  test('uses non-live account classification and builds IDEALPRO cash contracts', () => {
    expect(nonLiveConfig).toMatchObject({
      expectedAccountClass: 'NON_LIVE',
      tradingEnabled: false,
      host: '127.0.0.1',
      port: 7497,
      clientId: 1,
    });
    expect(makeForexContract('eur/usd')).toEqual({
      symbol: 'EUR',
      secType: 'CASH',
      exchange: 'IDEALPRO',
      currency: 'USD',
    });
    expect(() => makeForexContract('invalid')).toThrow('Invalid FX instrument');
  });

  test('rejects non-live transmission and requires every static LIVE gate', () => {
    expect(() => getIBKRConfig({
      IBKR_EXPECTED_ACCOUNT_CLASS: 'NON_LIVE',
      IBKR_PORT: '7497',
      IBKR_TRADING_ENABLED: 'true',
    })).toThrow('LIVE account class');
    expect(() => getIBKRConfig({
      IBKR_EXPECTED_ACCOUNT_CLASS: 'LIVE',
      IBKR_PORT: '7496',
      IBKR_TRADING_ENABLED: 'true',
    })).toThrow('explicit live account');
    expect(() => getIBKRConfig({
      IBKR_EXPECTED_ACCOUNT_CLASS: 'LIVE',
      IBKR_PORT: '7496',
      IBKR_TRADING_ENABLED: 'true',
      IBKR_ACCOUNT: 'U-LIVE',
    })).toThrow('LIVE_TRADING_ENABLED=true');
    expect(() => getIBKRConfig({
      IBKR_EXPECTED_ACCOUNT_CLASS: 'NON_LIVE',
      IBKR_PORT: '7497',
      IBKR_TRADING_ENABLED: 'yes',
    })).toThrow('IBKR_TRADING_ENABLED must be true or false');
  });

  test('streams the complete pair matrix into the existing quote and account contract', async () => {
    const api = new FakeIBApi();
    let hydrationCompleteCount = 0;
    const client = new IBKRClient(nonLiveConfig, () => api, {
      onHydrationComplete: () => { hydrationCompleteCount += 1; },
    }, { hydrationRequestDelayMs: 0 });
    await client.connect();
    await client.awaitHydrationDispatch();

    expect(api.marketDataRequests).toHaveLength(0);
    expect(api.historicalDataRequests).toHaveLength(36);
    expect(new Set(api.historicalDataRequests.map((request) => request.barSize)))
      .toEqual(new Set(['1 hour', '5 mins']));
    expect(api.historicalDataRequests.some((request) => request.barSize === '1 min'))
      .toBe(false);
    expect(api.historicalDataRequests.slice(0, 2)).toEqual([
      {
        requestId: 6000,
        contract: makeForexContract(DEFAULT_INSTRUMENTS[0]),
        endDateTime: '',
        duration: '1 M',
        barSize: '1 hour',
        whatToShow: 'MIDPOINT',
        useRth: 0,
        formatDate: 1,
        keepUpToDate: false,
      },
      {
        requestId: 6001,
        contract: makeForexContract(DEFAULT_INSTRUMENTS[0]),
        endDateTime: '',
        duration: '2 D',
        barSize: '5 mins',
        whatToShow: 'MIDPOINT',
        useRth: 0,
        formatDate: 1,
        keepUpToDate: false,
      },
    ]);
    for (const request of api.historicalDataRequests) {
      api.emit('historicalData', request.requestId, `bar-${request.requestId}`, 1, 2, 0.5, 1.5, 0);
      api.emit('historicalData', request.requestId, 'finished-', -1, -1, -1, -1, -1);
    }
    await client.awaitPersistence();
    expect(hydrationCompleteCount).toBe(1);
    expect(api.marketDataRequests).toHaveLength(18);
    const firstPair = `${DEFAULT_INSTRUMENTS[0].slice(0, 3)}/${DEFAULT_INSTRUMENTS[0].slice(3)}`;
    expect(macroOneHourCache[firstPair]).toEqual([1.5]);
    expect(microFiveMinuteCache[firstPair]).toEqual([
      expect.objectContaining({ timestamp: 'bar-6001', close: 1.5 }),
    ]);
    expect(Object.keys(apiRequestTracker)).toHaveLength(0);
    const eurUsd = api.marketDataRequests.find(
      ({ contract }) => contract.symbol === 'EUR' && contract.currency === 'USD'
    );
    expect(eurUsd).toBeDefined();
    api.emit('tickPrice', eurUsd!.requestId, 1, 1.0849);
    api.emit('tickPrice', eurUsd!.requestId, 2, 1.0851);

    expect(client.getPrices()).toContainEqual({
      instrument: 'EURUSD',
      bid: 1.0849,
      ask: 1.0851,
      spread: expect.closeTo(2, 8),
    });
    expect(client.getAccountSnapshot()).toMatchObject({
      account: 'DU123456',
      balance: 25000,
      marginAvailable: 20000,
      openTradeCount: 1,
    });
    expect(client.getRuntimeSnapshot()).toMatchObject({
      accountValuesSynchronized: true,
      positionsSynchronized: true,
      openOrdersSynchronized: true,
    });
    expect(client.getBrokerState('EURUSD')).toMatchObject({
      unresolvedOpenOrderMismatch: false,
      unresolvedCallbackGaps: false,
      marketDataHealthy: true,
      nextValidIdSynchronized: false,
      killSwitchActive: true,
    });
  });

  test('normalizes execution and commission events for persistence hooks', async () => {
    const api = new FakeIBApi();
    const executions: unknown[] = [];
    const commissions: unknown[] = [];
    const client = new IBKRClient(nonLiveConfig, () => api, {
      onExecution: async (execution) => { executions.push(execution); },
      onCommission: async (commission) => { commissions.push(commission); },
    }, { hydrationRequestDelayMs: 0 });
    await client.connect();
    await client.awaitHydrationDispatch();

    api.emit('execDetails', 1, makeForexContract('GBPUSD'), {
      orderId: 1000,
      permId: 90001,
      execId: 'execution-1',
      acctNumber: 'DU123456',
      side: 'BOT',
      shares: 5000,
      price: 1.275,
      time: '20260730 12:00:00',
      liquidation: 0,
    });
    api.emit('commissionReport', {
      execId: 'execution-1',
      commission: 2.5,
      currency: 'USD',
      realizedPNL: 40,
    });
    await client.awaitPersistence();

    expect(executions).toEqual([expect.objectContaining({
      executionId: 'execution-1',
      permanentId: 90001,
      instrument: 'GBPUSD',
      quantity: 5000,
      price: 1.275,
    })]);
    expect(commissions).toEqual([{
      executionId: 'execution-1',
      commission: 2.5,
      currency: 'USD',
      realizedPnl: 40,
    }]);
  });

  test('publishes discovered account and session identity metrics', async () => {
    const api = new FakeIBApi();
    const accounts: string[] = [];
    const sessions: unknown[] = [];
    const client = new IBKRClient(nonLiveConfig, () => api, {
      onAccountDiscovered: (account) => { accounts.push(account); },
      onSessionIdentified: (session) => { sessions.push(session); },
    }, { hydrationRequestDelayMs: 0 });
    await client.connect();
    await client.awaitHydrationDispatch();
    api.emit('nextValidId', 7401);
    await client.awaitPersistence();

    expect(accounts).toEqual(['DU123456']);
    expect(sessions).toEqual([expect.objectContaining({
      nextValidOrderId: 7401,
      synchronizedAt: expect.any(String),
    })]);
    expect(client.getRuntimeSnapshot().nextValidOrderId).toBe(7401);
  });

  test('tracks order lifecycle changes and suppresses duplicate IBKR statuses', async () => {
    const api = new FakeIBApi();
    const statuses: unknown[] = [];
    const client = new IBKRClient(nonLiveConfig, () => api, {
      onOrderStatus: (status) => { statuses.push(status); },
    }, { hydrationRequestDelayMs: 0 });
    await client.connect();
    await client.awaitHydrationDispatch();

    api.emit('orderStatus', 7401, 'Submitted', 0, 10_000, 0, 99001, 0, 0);
    api.emit('orderStatus', 7401, 'Submitted', 0, 10_000, 0, 99001, 0, 0);
    api.emit('orderStatus', 7401, 'Filled', 10_000, 0, 1.1012, 99001, 0, 1.1012);
    await client.awaitPersistence();

    expect(statuses).toHaveLength(2);
    expect(client.getOrderStatuses()).toEqual([expect.objectContaining({
      orderId: 7401,
      status: 'Filled',
      filled: 10_000,
      remaining: 0,
      permanentId: 99001,
    })]);
    expect(client.getRuntimeSnapshot().trackedOrderCount).toBe(1);
  });

  test('correlates completed hourly and five-minute strategy snapshots', async () => {
    const api = new FakeIBApi();
    const hydrated: unknown[] = [];
    const client = new IBKRClient(nonLiveConfig, () => api, {
      onStrategyHydrated: async (data) => { hydrated.push(data); },
    }, { hydrationRequestDelayMs: 0 });
    await client.connect();
    await client.awaitHydrationDispatch();

    api.emit('historicalData', 6000, 'hourly', 1, 2, 0.5, 1.5, 0);
    api.emit('historicalData', 6000, 'finished-', -1, -1, -1, -1, -1);
    expect(hydrated).toHaveLength(0);
    api.emit('historicalData', 6001, 'five-minute', 1.4, 1.6, 1.3, 1.5, 0);
    api.emit('historicalData', 6001, 'finished-', -1, -1, -1, -1, -1);
    expect(hydrated).toHaveLength(0);
    for (const request of api.historicalDataRequests.slice(2)) {
      api.emit('historicalData', request.requestId, 'finished-', -1, -1, -1, -1, -1);
    }
    await client.awaitPersistence();

    expect(hydrated).toHaveLength(18);
    expect(hydrated[0]).toEqual({
      pair: `${DEFAULT_INSTRUMENTS[0].slice(0, 3)}/${DEFAULT_INSTRUMENTS[0].slice(3)}`,
      oneHourBars: [{
        timestamp: 'hourly',
        open: 1,
        high: 2,
        low: 0.5,
        close: 1.5,
        volume: 0,
      }],
      fiveMinuteBars: [{
        timestamp: 'five-minute',
        open: 1.4,
        high: 1.6,
        low: 1.3,
        close: 1.5,
        volume: 0,
      }],
    });
  });

  test('retries a failed hydration request before opening live market data', async () => {
    const api = new FakeIBApi();
    let hydrationCompleteCount = 0;
    const client = new IBKRClient(nonLiveConfig, () => api, {
      onHydrationComplete: () => { hydrationCompleteCount += 1; },
    }, {
      hydrationRequestDelayMs: 0,
      hydrationRetryDelayMs: 0,
      hydrationMaxRetries: 1,
    });
    await client.connect();
    await client.awaitHydrationDispatch();

    api.emit('error', 6000, 162, 'Historical market data service error');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(api.historicalDataRequests).toHaveLength(37);
    expect(api.historicalDataRequests.at(-1)?.requestId).toBe(6000);
    for (const requestId of Object.keys(apiRequestTracker).map(Number)) {
      api.emit('historicalData', requestId, 'finished-', -1, -1, -1, -1, -1);
    }
    await client.awaitPersistence();

    expect(hydrationCompleteCount).toBe(1);
    expect(api.marketDataRequests).toHaveLength(18);
  });

  test('recovers the hydration request ID from the native error signature', async () => {
    const api = new FakeIBApi();
    const client = new IBKRClient(nonLiveConfig, () => api, {}, {
      hydrationRequestDelayMs: 0,
      hydrationRetryDelayMs: 0,
      hydrationMaxRetries: 1,
    });
    await client.connect();
    await client.awaitHydrationDispatch();

    api.emit('error', new Error('Historical request failed'), 162, 6000);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(api.historicalDataRequests).toHaveLength(37);
    expect(api.historicalDataRequests.at(-1)?.requestId).toBe(6000);
  });

  test('aborts the hydration barrier after retries are exhausted', async () => {
    const api = new FakeIBApi();
    const client = new IBKRClient(nonLiveConfig, () => api, {}, {
      hydrationRequestDelayMs: 0,
      hydrationMaxRetries: 0,
    });
    await client.connect();
    await client.awaitHydrationDispatch();

    api.emit('error', 6000, 162, 'Historical market data service error');
    for (const request of api.historicalDataRequests.slice(1)) {
      api.emit('historicalData', request.requestId, 'finished-', -1, -1, -1, -1, -1);
    }

    expect(client.status.detail).toContain('strategy hydration failed');
    expect(api.marketDataRequests).toHaveLength(0);
    expect(Object.keys(apiRequestTracker)).toHaveLength(0);
  });

  test('rejects one-minute historical candles', async () => {
    const api = new FakeIBApi();
    const client = new IBKRClient(
      nonLiveConfig,
      () => api,
      {},
      { hydrationRequestDelayMs: 0 }
    );
    await client.connect();
    await client.awaitHydrationDispatch();
    expect(() => client.requestHistoricalData('EURUSD', '1 D', '1 min'))
      .toThrow('only 1 hour and 5 mins are allowed');
    expect(() => client.requestHistoricalData('EURUSD', '1 D', '1min'))
      .toThrow('only 1 hour and 5 mins are allowed');
    expect(() => client.requestHistoricalData('EURUSD', '1 D', '30 secs'))
      .toThrow('only 1 hour and 5 mins are allowed');
  });

  test('correlates a paced five-minute durability request through the owned client', async () => {
    const api = new FakeIBApi();
    const client = new IBKRClient(
      nonLiveConfig,
      () => api,
      {},
      { hydrationRequestDelayMs: 0 }
    );
    await client.connect();
    await client.awaitHydrationDispatch();

    const barsPromise = client.requestHistoricalData('EURUSD', '1 D', '5 mins');
    const request = api.historicalDataRequests.at(-1)!;
    expect(request).toMatchObject({
      requestId: 500_000,
      contract: makeForexContract('EURUSD'),
      duration: '1 D',
      barSize: '5 mins',
      whatToShow: 'MIDPOINT',
      useRth: 0,
      formatDate: 1,
      keepUpToDate: false,
    });

    api.emit(
      'historicalData',
      request.requestId,
      '20260802 12:30:00',
      1.1,
      1.101,
      1.099,
      1.1005,
      42
    );
    api.emit('historicalData', request.requestId, 'finished-', -1, -1, -1, -1, -1);

    expect(await barsPromise).toEqual([{
      timestamp: '20260802 12:30:00',
      open: 1.1,
      high: 1.101,
      low: 1.099,
      close: 1.1005,
      volume: 42,
    }]);
    client.disconnect();
  });
});

describe('production secret validation', () => {
  test('rejects an ephemeral encryption key in production', () => {
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        '-e',
        `process.env.NODE_ENV = 'production';
         delete process.env.FERNET_KEY;
         const { initializeEncryption } = await import('./src/config/encryption.ts');
         initializeEncryption();`,
      ],
      cwd: new URL('..', import.meta.url).pathname,
      stderr: 'pipe',
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain(
      'FERNET_KEY must be configured in production'
    );
  });
});

describe('production Chroma initialization', () => {
  test('uses host and port compatibility settings without deleting memory', async () => {
    const originalFetch = globalThis.fetch;
    const originalUrl = process.env.CHROMA_URL;
    const originalHost = process.env.CHROMA_SERVER_HOST;
    const originalPort = process.env.CHROMA_SERVER_HTTP_PORT;
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    delete process.env.CHROMA_URL;
    process.env.CHROMA_SERVER_HOST = '127.0.0.1';
    process.env.CHROMA_SERVER_HTTP_PORT = '8000';
    globalThis.fetch = (async (input, init) => {
      const body = JSON.parse(String(init?.body)) as { name: string };
      requests.push({ url: String(input), method: String(init?.method), body });
      return Response.json({ id: `${body.name}-id` });
    }) as typeof fetch;

    try {
      await new ChromaMemoryHub().initCollections();
      expect(requests).toHaveLength(10);
      expect(requests.every((request) => request.method === 'POST')).toBe(true);
      expect(
        requests.every((request) =>
          request.url.startsWith(
            'http://127.0.0.1:8000/api/v2/tenants/default_tenant/databases/default_database/collections'
          )
        )
      ).toBe(true);
      expect(requests.map((request) => (request.body as { name: string }).name))
        .toEqual(expect.arrayContaining([
          'fx_macro_event_memory',
          'ibkr_execution_analytics',
          'ibkr_order_book_memory',
          'ibkr_structural_memory',
          'adaptive_episodic_opportunity_memory',
          'adaptive_setup_performance_memory',
          'adaptive_policy_experiment_memory',
          'adaptive_regime_transition_memory',
          'adaptive_operational_incident_memory',
          'adaptive_lifetime_summary_memory',
        ]));
      expect(requests).toContainEqual(expect.objectContaining({
        body: {
          name: 'ibkr_structural_memory',
          get_or_create: true,
          metadata: { 'hnsw:space': 'cosine' },
        },
      }));
    } finally {
      globalThis.fetch = originalFetch;
      if (originalUrl === undefined) delete process.env.CHROMA_URL;
      else process.env.CHROMA_URL = originalUrl;
      if (originalHost === undefined) delete process.env.CHROMA_SERVER_HOST;
      else process.env.CHROMA_SERVER_HOST = originalHost;
      if (originalPort === undefined) delete process.env.CHROMA_SERVER_HTTP_PORT;
      else process.env.CHROMA_SERVER_HTTP_PORT = originalPort;
    }
  });
});
