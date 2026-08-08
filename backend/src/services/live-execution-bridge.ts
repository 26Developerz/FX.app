import type { ExecutionPreview } from './execution-preview-advisor.js';
import {
  InMemoryIntentRegistry,
  processBacktestPreview,
  type ExecutionLineage,
  type OrderIntent,
} from './unified-execution-pipeline.js';

export interface LiveBridgeInput {
  previewId: string;
  clientRequestId: string;
  intentId: string;
  accountId: string;
  preview: ExecutionPreview;
  lineage: ExecutionLineage;
}

export class LiveExecutionBridge {
  constructor(private readonly registry = new InMemoryIntentRegistry()) {}

  async process(
    input: LiveBridgeInput,
    savePreview: (intent: OrderIntent) => Promise<void>
  ): Promise<OrderIntent> {
    if (input.preview.status !== 'READY_FOR_LIVE_REVIEW') {
      throw new Error('Only ready previews can become economic intents.');
    }
    const entry = input.preview.legs.find((leg) => leg.role === 'ENTRY');
    const takeProfit = input.preview.legs.find((leg) => leg.role === 'TAKE_PROFIT');
    const trailingStop = input.preview.legs.find((leg) => leg.role === 'TRAILING_STOP');
    if (
      !entry || !takeProfit || !trailingStop ||
      takeProfit.limitPrice === null || trailingStop.trailAmount === null
    ) {
      throw new Error('Ready preview is missing entry or exit economics.');
    }

    const notionalUsd = input.preview.liveMarketPrice * entry.quantity;
    let savedIntent: OrderIntent | undefined;
    await processBacktestPreview({
      clientRequestId: input.clientRequestId,
      intentId: input.intentId,
      pair: input.preview.pair,
      side: input.preview.action,
      requestedPrice: input.preview.liveMarketPrice,
      quantity: entry.quantity,
      exitPlan: {
        takeProfitPrice: takeProfit.limitPrice,
        trailingAmount: trailingStop.trailAmount,
      },
      lineage: input.lineage,
    }, {
      environment: {
        mode: 'BACKTEST',
        liveAuthority: 0,
        expectedAccountId: input.accountId,
        allowedAccountIds: new Set([input.accountId]),
        maxOrderNotionalUsd: notionalUsd,
        maxPositionNotionalUsd: notionalUsd,
        maxDailyLossUsd: Math.max(input.preview.liveRiskUsd, 1),
        maxOpenOrders: 1,
        transmissionEnabled: false,
        deploymentHash: 'UNRELEASED',
      },
      intentReservationDurability: 'PROCESS_LOCAL',
      dependencies: {
        buildOrderIntent(signal) {
          return { ...signal, notionalUsd, transmit: false };
        },
        reserveIntent: (reservation) => this.registry.reserve(reservation),
        async savePreview(intent) {
          savedIntent = intent;
          await savePreview(intent);
          return { previewId: input.previewId };
        },
        async enqueueObservationAudit() {
          throw new Error('Observation execution is not configured by the live bridge.');
        },
        async simulate() {
          throw new Error('Simulation is not configured by the live bridge.');
        },
        async submit() {
          throw new Error('Order transmission is not configured by the live bridge.');
        },
      },
    });
    if (!savedIntent) throw new Error('Live review intent was not saved.');
    return savedIntent;
  }
}