import { describe, expect, spyOn, test } from 'bun:test';
import { DeferredStoragePipeline } from '../src/services/deferred-storage-pipeline';

describe('DeferredStoragePipeline', () => {
  test('retains normalized telemetry in an isolated snapshot', () => {
    DeferredStoragePipeline.deferHistoricalRecord(
      8_820_124,
      'audjpy',
      {
        entryPrice: 94.25,
        exitPrice: 94.62,
        grossPips: 37,
        netProfitUsd: 370,
        exitReason: 'TAKE_PROFIT',
      },
      'TRADE_HISTORY'
    );

    const snapshot = DeferredStoragePipeline.getDeferredQueueSnapshot();
    const record = snapshot.find(({ permId }) => permId === 8_820_124);
    expect(record).toMatchObject({
      pair: 'AUD/JPY',
      metrics: {
        exitReason: 'TAKE_PROFIT',
        originModule: 'TRADE_HISTORY',
      },
    });

    record!.metrics.exitReason = 'MUTATED_COPY';
    expect(
      DeferredStoragePipeline.getDeferredQueueSnapshot()
        .find(({ permId }) => permId === 8_820_124)?.metrics.exitReason
    ).toBe('TAKE_PROFIT');
  });

  test('rejects invalid identifiers and instruments', () => {
    expect(() => DeferredStoragePipeline.deferHistoricalRecord(
      -1,
      'EUR/USD',
      {},
      'ERROR_LOG'
    )).toThrow('non-negative safe integer');
    expect(() => DeferredStoragePipeline.deferHistoricalRecord(
      1,
      'INVALID',
      {},
      'ERROR_LOG'
    )).toThrow('Invalid FX pair');
  });

  test('bounds memory use and retains the newest 500 records', () => {
    const consoleWarn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (let index = 0; index < 501; index += 1) {
        DeferredStoragePipeline.deferHistoricalRecord(
          9_000_000 + index,
          'EUR/USD',
          { index },
          'EXECUTION_METRICS'
        );
      }
    } finally {
      consoleWarn.mockRestore();
    }

    const snapshot = DeferredStoragePipeline.getDeferredQueueSnapshot();
    expect(snapshot).toHaveLength(500);
    expect(snapshot.some(({ permId }) => permId === 9_000_000)).toBe(false);
    expect(snapshot.some(({ permId }) => permId === 9_000_500)).toBe(true);
  });
});