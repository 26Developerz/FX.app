import { EventEmitter } from 'node:events';
import { describe, expect, test } from 'bun:test';
import type { IBKRConfig } from '../src/config/ibkr-config';
import { IBKRClient, type IBApiLike, type IBKRContract } from '../src/services/ibkr-client';
import type { Contract, Order } from '@stoqey/ib';

class FakeIBApi extends EventEmitter implements IBApiLike {
  isConnected = false;
  readonly placedOrders: Array<{ id: number; contract: Contract; order: Order }> = [];
  readonly cancelledOrders: number[] = [];
  globalCancellationCount = 0;

  constructor(private readonly connectImmediately: boolean) {
    super();
  }

  connect(): this {
    if (this.connectImmediately) {
      this.isConnected = true;
      this.emit('connected');
    }
    return this;
  }

  disconnect(): this {
    this.isConnected = false;
    return this;
  }

  reqAccountSummary(): this { return this; }
  reqPositions(): this { return this; }
  reqOpenOrders(): this { return this; }
  reqMktData(): this { return this; }
  reqHistoricalData(
    _reqId: number,
    _contract: IBKRContract,
    _endDateTime: string | undefined,
    _duration: string,
    _barSize: string,
    _whatToShow: string,
    _useRth: number,
    _formatDate: number,
    _keepUpToDate: boolean
  ): this { return this; }
  placeOrder(id: number, contract: Contract, order: Order): this {
    this.placedOrders.push({ id, contract, order });
    return this;
  }
  cancelOrder(orderId: number): this {
    this.cancelledOrders.push(orderId);
    return this;
  }
  reqGlobalCancel(): this {
    this.globalCancellationCount += 1;
    return this;
  }
}

const config: IBKRConfig = {
  expectedAccountClass: 'NON_LIVE',
  tradingEnabled: false,
  host: '127.0.0.1',
  port: 7497,
  clientId: 1,
  expectedLiveAccountId: null,
  connectionTimeoutMs: 10,
  deploymentHash: 'UNRELEASED',
};

function makeClient(api: FakeIBApi): IBKRClient {
  return new IBKRClient(config, () => api, {}, {
    hydrationRequestDelayMs: 0,
    hydrationRequestTimeoutMs: 1_000,
  });
}

describe('IBKRClient connection listener lifecycle', () => {
  test('removes the temporary listener after connecting', async () => {
    const api = new FakeIBApi(true);
    const client = makeClient(api);

    await client.connect();

    expect(api.listenerCount('connected')).toBe(1);
    client.disconnect();
  });

  test('removes the temporary listener after timing out', async () => {
    const api = new FakeIBApi(false);
    const client = makeClient(api);

    await expect(client.connect()).rejects.toThrow('IBKR connection timed out');

    expect(api.listenerCount('connected')).toBe(1);
    client.disconnect();
  });

  test('submits immutable bracket economics and waits for broker acknowledgement', async () => {
    const api = new FakeIBApi(true);
    const client = new IBKRClient({
      ...config,
      expectedAccountClass: 'LIVE',
      tradingEnabled: true,
      expectedLiveAccountId: 'U-LIVE',
    }, () => api, {}, { hydrationRequestDelayMs: 0 });
    await client.connect();
    api.emit('nextValidId', 100);
    const resultPromise = client.submitBracket({
      clientRequestId: 'request-1',
      intentId: '11111111-1111-4111-8111-111111111111',
      pair: 'EUR/USD',
      side: 'BUY',
      requestedPrice: 1.1,
      quantity: 10_000,
      notionalUsd: 11_000,
      transmit: true,
      exitPlan: { takeProfitPrice: 1.102, trailingAmount: 0.001 },
      lineage: {
        candidateId: '22222222-2222-4222-8222-222222222222',
        strategyRunId: '33333333-3333-4333-8333-333333333333',
        signalId: '44444444-4444-4444-8444-444444444444',
        snapshotId: '55555555-5555-4555-8555-555555555555',
        correlationId: '66666666-6666-4666-8666-666666666666',
      },
    });
    expect(api.placedOrders.map(({ id }) => id)).toEqual([100, 101, 102]);
    expect(api.placedOrders.map(({ order }) => order.transmit)).toEqual([false, false, true]);
    expect(api.placedOrders[1]?.order.lmtPrice).toBe(1.102);
    expect(api.placedOrders[2]?.order.auxPrice).toBe(0.001);
    expect(api.placedOrders.every(({ order }) =>
      order.orderRef === '11111111-1111-4111-8111-111111111111')).toBe(true);
    api.emit('orderStatus', 100, 'Submitted', 0, 10_000, 0, 900, 0, 0);
    api.emit('orderStatus', 101, 'PreSubmitted', 0, 10_000, 0, 901, 100, 0);
    api.emit('orderStatus', 102, 'PreSubmitted', 0, 10_000, 0, 902, 100, 0);
    expect(await resultPromise).toEqual({
      status: 'ACKNOWLEDGED',
      brokerOrderId: '100',
      bracketOrderIds: { takeProfit: '101', protectiveStop: '102' },
    });

    client.cancelOrder(100);
    client.cancelAllOrders();
    expect(api.cancelledOrders).toEqual([100]);
    expect(api.globalCancellationCount).toBe(1);

    const closeResult = client.closePosition({
      instrument: 'EUR/USD',
      positionQuantity: 5_000,
      closeIntentId: 'close-1',
    });
    expect(api.placedOrders[3]?.order.action).toBe('SELL');
    expect(api.placedOrders[3]?.order.totalQuantity).toBe(5_000);
    expect(api.placedOrders[3]?.order.orderRef).toBe('close-1');
    api.emit('orderStatus', 103, 'Submitted', 0, 5_000, 0, 903, 0, 0);
    expect(await closeResult).toEqual({ status: 'ACKNOWLEDGED', brokerOrderId: '103' });
    client.disconnect();
  });

  test('returns UNKNOWN when any bracket leg is inactive', async () => {
    const api = new FakeIBApi(true);
    const client = new IBKRClient({
      ...config,
      expectedAccountClass: 'LIVE',
      tradingEnabled: true,
      expectedLiveAccountId: 'U-LIVE',
    }, () => api, {}, { hydrationRequestDelayMs: 0 });
    await client.connect();
    api.emit('nextValidId', 200);
    const resultPromise = client.submitBracket({
      clientRequestId: 'request-2',
      intentId: '77777777-7777-4777-8777-777777777777',
      pair: 'EUR/USD',
      side: 'SELL',
      requestedPrice: 1.1,
      quantity: 10_000,
      notionalUsd: 11_000,
      transmit: true,
      exitPlan: { takeProfitPrice: 1.098, trailingAmount: 0.001 },
      lineage: {
        candidateId: '22222222-2222-4222-8222-222222222222',
        strategyRunId: '33333333-3333-4333-8333-333333333333',
        signalId: '44444444-4444-4444-8444-444444444444',
        snapshotId: '55555555-5555-4555-8555-555555555555',
        correlationId: '66666666-6666-4666-8666-666666666666',
      },
    }, 5_000, 'attempt-2');
    api.emit('orderStatus', 200, 'Submitted', 0, 10_000, 0, 910, 0, 0);
    api.emit('orderStatus', 201, 'Inactive', 0, 10_000, 0, 911, 200, 0);
    expect(await resultPromise).toEqual({
      status: 'UNKNOWN',
      executionAttemptId: 'attempt-2',
      brokerOrderId: '200',
      bracketOrderIds: { takeProfit: '201', protectiveStop: '202' },
    });
    client.disconnect();
  });
});