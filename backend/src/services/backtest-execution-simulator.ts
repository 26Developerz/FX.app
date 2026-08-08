import type { OrderIntent } from './unified-execution-pipeline.js';

export interface BacktestMarketPoint {
  timestampMs: number;
  bid: number;
  ask: number;
}

export interface BacktestExecutionAssumptions {
  pipSize: number;
  slippagePips: number;
  gapPips: number;
  latencyMs: number;
  rejectionProbability: number;
  partialFillProbability: number;
  cancellationProbability: number;
  commissionUsdPerMillion: number;
  financingUsdPerDay: number;
}

export interface BacktestSimulationRequest {
  runId: string;
  randomSeed: number;
  intent: OrderIntent;
  marketPath: readonly BacktestMarketPoint[];
  assumptions: BacktestExecutionAssumptions;
}

export interface BacktestSimulationResult {
  runId: string;
  orderId: string;
  status: 'REJECTED' | 'CANCELLED' | 'PARTIALLY_FILLED' | 'FILLED' | 'UNRESOLVED';
  filledQuantity: number;
  entryPrice: number | null;
  exitPrice: number | null;
  exitReason: 'TAKE_PROFIT' | 'TRAILING_STOP' | 'END_OF_DATA' | null;
  commissionUsd: number;
  financingUsd: number;
  netProfitUsd: number;
  latencyMs: number;
}

function assertProbability(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${name} must be between zero and one`);
  }
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4_294_967_296;
  };
}

function validate(request: BacktestSimulationRequest): void {
  const { assumptions, intent, marketPath } = request;
  if (!request.runId.trim()) throw new Error('Backtest run ID is required');
  if (!Number.isInteger(request.randomSeed) || request.randomSeed < 0) {
    throw new Error('Backtest random seed must be a non-negative integer');
  }
  if (!Number.isSafeInteger(intent.quantity) || intent.quantity <= 0) {
    throw new Error('Backtest intent quantity must be a positive integer');
  }
  for (const [name, value] of [
    ['pipSize', assumptions.pipSize],
    ['commissionUsdPerMillion', assumptions.commissionUsdPerMillion],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive`);
  }
  for (const [name, value] of [
    ['slippagePips', assumptions.slippagePips],
    ['gapPips', assumptions.gapPips],
    ['latencyMs', assumptions.latencyMs],
    ['financingUsdPerDay', assumptions.financingUsdPerDay],
  ] as const) {
    if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be non-negative`);
  }
  assertProbability('rejectionProbability', assumptions.rejectionProbability);
  assertProbability('partialFillProbability', assumptions.partialFillProbability);
  assertProbability('cancellationProbability', assumptions.cancellationProbability);
  if (marketPath.length === 0) throw new Error('Backtest market path is required');
  for (let index = 0; index < marketPath.length; index += 1) {
    const point = marketPath[index]!;
    if (
      !Number.isFinite(point.timestampMs) ||
      !Number.isFinite(point.bid) ||
      !Number.isFinite(point.ask) ||
      point.bid <= 0 ||
      point.ask < point.bid ||
      (index > 0 && point.timestampMs <= marketPath[index - 1]!.timestampMs)
    ) throw new Error('Backtest market path must contain chronological valid quotes');
  }
}

export function simulateBacktestExecution(
  request: BacktestSimulationRequest
): BacktestSimulationResult {
  validate(request);
  const { assumptions, intent, marketPath } = request;
  const random = seededRandom(request.randomSeed);
  const orderId = `${request.runId}:${intent.intentId}`;
  if (random() < assumptions.rejectionProbability) {
    return {
      runId: request.runId,
      orderId,
      status: 'REJECTED',
      filledQuantity: 0,
      entryPrice: null,
      exitPrice: null,
      exitReason: null,
      commissionUsd: 0,
      financingUsd: 0,
      netProfitUsd: 0,
      latencyMs: assumptions.latencyMs,
    };
  }

  const eligibleAt = marketPath[0]!.timestampMs + assumptions.latencyMs;
  const entryPoint = marketPath.find((point) => point.timestampMs >= eligibleAt);
  if (!entryPoint || random() < assumptions.cancellationProbability) {
    return {
      runId: request.runId,
      orderId,
      status: 'CANCELLED',
      filledQuantity: 0,
      entryPrice: null,
      exitPrice: null,
      exitReason: null,
      commissionUsd: 0,
      financingUsd: 0,
      netProfitUsd: 0,
      latencyMs: assumptions.latencyMs,
    };
  }

  const partial = random() < assumptions.partialFillProbability;
  const filledQuantity = partial ? Math.max(1, Math.floor(intent.quantity / 2)) : intent.quantity;
  const adversePips = assumptions.slippagePips + assumptions.gapPips;
  const entryPrice = intent.side === 'BUY'
    ? entryPoint.ask + adversePips * assumptions.pipSize
    : entryPoint.bid - adversePips * assumptions.pipSize;
  const stopPrice = intent.side === 'BUY'
    ? entryPrice - intent.exitPlan.trailingAmount
    : entryPrice + intent.exitPlan.trailingAmount;
  let exitPrice: number | null = null;
  let exitReason: BacktestSimulationResult['exitReason'] = null;
  let exitTimestampMs = entryPoint.timestampMs;
  for (const point of marketPath) {
    if (point.timestampMs < entryPoint.timestampMs) continue;
    const targetHit = intent.side === 'BUY'
      ? point.bid >= intent.exitPlan.takeProfitPrice
      : point.ask <= intent.exitPlan.takeProfitPrice;
    const stopHit = intent.side === 'BUY' ? point.bid <= stopPrice : point.ask >= stopPrice;
    if (stopHit) {
      exitPrice = stopPrice;
      exitReason = 'TRAILING_STOP';
      exitTimestampMs = point.timestampMs;
      break;
    }
    if (targetHit) {
      exitPrice = intent.exitPlan.takeProfitPrice;
      exitReason = 'TAKE_PROFIT';
      exitTimestampMs = point.timestampMs;
      break;
    }
  }
  if (exitPrice === null) {
    const last = marketPath.at(-1)!;
    exitPrice = intent.side === 'BUY' ? last.bid : last.ask;
    exitReason = 'END_OF_DATA';
    exitTimestampMs = last.timestampMs;
  }
  const direction = intent.side === 'BUY' ? 1 : -1;
  const grossProfitUsd = (exitPrice - entryPrice) * filledQuantity * direction;
  const commissionUsd = entryPrice * filledQuantity / 1_000_000 *
    assumptions.commissionUsdPerMillion * 2;
  const heldDays = Math.max(0, exitTimestampMs - entryPoint.timestampMs) / 86_400_000;
  const financingUsd = heldDays * assumptions.financingUsdPerDay;
  return {
    runId: request.runId,
    orderId,
    status: partial ? 'PARTIALLY_FILLED' : 'FILLED',
    filledQuantity,
    entryPrice,
    exitPrice,
    exitReason,
    commissionUsd,
    financingUsd,
    netProfitUsd: grossProfitUsd - commissionUsd - financingUsd,
    latencyMs: assumptions.latencyMs,
  };
}