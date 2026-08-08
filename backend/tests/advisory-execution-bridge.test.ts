import { describe, expect, test } from 'bun:test';
import { LiveExecutionBridge } from '../src/services/live-execution-bridge';
import type { ExecutionPreview } from '../src/services/execution-preview-advisor';

const preview: ExecutionPreview = {
  status: 'READY_FOR_LIVE_REVIEW',
  pair: 'EUR/USD',
  action: 'BUY',
  liveMarketPrice: 1.10002,
  spreadPips: 0.4,
  adverseSlippagePips: 0.2,
  atrPips: 5,
  stopDistancePips: 6,
  liveRiskUsd: 2_000,
  liveQuantity: 3_333_333,
  patternDocumentId: 'pattern-1',
  structure: {
    regime: 'STRUCTURE:NORMAL_REGIME',
    actionBias: 'NEUTRAL',
    sizeScale: 1,
    takeProfitScale: 1,
    stopScale: 1,
    resistance: 1.2,
    support: 1,
    averageRange: 0.001,
  },
  legs: [
    { role: 'ENTRY', action: 'BUY', orderType: 'MKT', quantity: 3_333_333, limitPrice: null, trailAmount: null, transmit: false },
    { role: 'TAKE_PROFIT', action: 'SELL', orderType: 'LMT', quantity: 3_333_333, limitPrice: 1.10122, trailAmount: null, transmit: false },
    { role: 'TRAILING_STOP', action: 'SELL', orderType: 'TRAIL', quantity: 3_333_333, limitPrice: null, trailAmount: 0.0006, transmit: false },
  ],
};

describe('LiveExecutionBridge', () => {
  test('preserves existing entry, target, stop, and quantity economics', async () => {
    const bridge = new LiveExecutionBridge();
    const intent = await bridge.process({
      previewId: 'preview-1',
      clientRequestId: 'request-1',
      intentId: 'intent-1',
      accountId: 'DU123',
      preview,
    }, async () => {});

    expect(intent.requestedPrice).toBe(preview.liveMarketPrice);
    expect(intent.quantity).toBe(preview.liveQuantity);
    expect(intent.exitPlan.takeProfitPrice).toBe(1.10122);
    expect(intent.exitPlan.trailingAmount).toBe(0.0006);
    expect(intent.transmit).toBe(false);
  });

  test('rejects duplicate internal intents', async () => {
    const bridge = new LiveExecutionBridge();
    const input = {
      previewId: 'preview-1',
      clientRequestId: 'request-1',
      intentId: 'intent-1',
      accountId: 'DU123',
      preview,
    };
    await bridge.process(input, async () => {});
    expect(bridge.process(input, async () => {})).rejects.toThrow('duplicate order intent');
  });
});