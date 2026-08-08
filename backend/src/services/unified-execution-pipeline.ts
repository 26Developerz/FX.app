export type TradingMode = 'BACKTEST' | 'LIVE';

export interface ExecutionEnvironment {
  mode: TradingMode;
  liveAuthority: number;
  expectedAccountId: string;
  allowedAccountIds: ReadonlySet<string>;
  maxOrderNotionalUsd: number;
  maxPositionNotionalUsd: number;
  maxDailyLossUsd: number;
  maxOpenOrders: number;
  transmissionEnabled: boolean;
  deploymentHash: string;
}

export interface ExitPlan {
  takeProfitPrice: number;
  trailingAmount: number;
}

export interface ExecutionLineage {
  candidateId: string;
  strategyRunId: string;
  signalId: string;
  snapshotId: string;
  correlationId: string;
}

export interface TradingSignal {
  clientRequestId: string;
  intentId: string;
  pair: string;
  side: 'BUY' | 'SELL';
  requestedPrice: number;
  quantity: number;
  exitPlan: ExitPlan;
  lineage: ExecutionLineage;
}

export interface OrderIntent extends TradingSignal {
  notionalUsd: number;
  transmit: boolean;
}

export interface BrokerState {
  connectedAccountId: string;
  accountClass: 'NON_LIVE' | 'LIVE';
  currentPositionNotionalUsd: number;
  dailyLossUsd: number;
  openOrderCount: number;
  unresolvedOpenOrderMismatch: boolean;
  reconciliationEpoch: string;
  positionsReconciliationEpoch: string;
  openOrdersReconciliationEpoch: string;
  unresolvedCallbackGaps: boolean;
  accountValuesUpdatedAtMs: number;
  accountValuesMaxAgeMs: number;
  quoteUpdatedAtMs: number;
  quoteMaxAgeMs: number;
  nextValidIdSynchronized: boolean;
  marketDataHealthy: boolean;
  cancellationPathHealthy: boolean;
  killSwitchActive: boolean;
}

export interface IntentReservationKey {
  accountId: string;
  mode: TradingMode;
  intentId: string;
}

export interface IntentReservation extends IntentReservationKey {
  intent: OrderIntent;
}

export interface LiveReleaseAuthorization {
  issuedAtMs: number;
  expiresAtMs: number;
  deploymentHash: string;
  accountId: string;
  source: 'separate-secret-store';
}

export type IntentReservationResult = 'RESERVED' | 'DUPLICATE' | 'UNKNOWN';
export type BrokerSubmissionResult =
  | {
      status: 'ACKNOWLEDGED';
      brokerOrderId: string;
      bracketOrderIds?: {
        takeProfit: string;
        protectiveStop: string;
      };
    }
  | {
      status: 'UNKNOWN';
      executionAttemptId: string;
      brokerOrderId?: string;
      bracketOrderIds?: {
        takeProfit: string;
        protectiveStop: string;
      };
    };
export type ExecutionResult =
  | { status: 'SIMULATED'; orderId: string }
  | { status: 'PREVIEW_SAVED'; previewId: string }
  | { status: 'OBSERVATION_RECORDED' }
  | { status: 'SUBMITTED'; brokerOrderId: string }
  | { status: 'RECONCILIATION_REQUIRED'; executionAttemptId: string };

export interface ExecutionDependencies {
  buildOrderIntent(signal: TradingSignal): OrderIntent;
  reserveIntent(
    reservation: IntentReservation
  ): IntentReservationResult | Promise<IntentReservationResult>;
  savePreview(intent: OrderIntent): Promise<{ previewId: string }>;
  enqueueObservationAudit(record: {
    intent: OrderIntent;
    liveAuthority: number;
    originalQuantity: number;
    observedAt: Date;
  }): Promise<void>;
  simulate(intent: OrderIntent): Promise<{ orderId: string }>;
  submit(intent: OrderIntent): Promise<BrokerSubmissionResult>;
}

export interface TradingContext {
  environment: ExecutionEnvironment;
  brokerState?: BrokerState;
  liveReleaseAuthorization?: LiveReleaseAuthorization;
  intentReservationDurability: 'PROCESS_LOCAL' | 'DURABLE';
  dependencies: ExecutionDependencies;
  nowMs?: number;
}

const LIVE_AUTHORIZATION_MAX_AGE_MS = 5 * 60_000;

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Execution blocked: ${name} must be finite and positive.`);
  }
}

function assertEnvironment(environment: ExecutionEnvironment): void {
  if (
    !Number.isFinite(environment.liveAuthority) ||
    environment.liveAuthority < 0 ||
    environment.liveAuthority > 1
  ) {
    throw new Error('Execution blocked: liveAuthority must be between zero and one.');
  }
  if (environment.mode === 'BACKTEST' && environment.liveAuthority !== 0) {
    throw new Error('Execution blocked: BACKTEST liveAuthority must be zero.');
  }
  assertFinitePositive('maxOrderNotionalUsd', environment.maxOrderNotionalUsd);
  assertFinitePositive('maxPositionNotionalUsd', environment.maxPositionNotionalUsd);
  assertFinitePositive('maxDailyLossUsd', environment.maxDailyLossUsd);
  if (!Number.isInteger(environment.maxOpenOrders) || environment.maxOpenOrders < 1) {
    throw new Error('Execution blocked: maxOpenOrders must be a positive integer.');
  }
  if (environment.mode === 'BACKTEST' && environment.transmissionEnabled) {
    throw new Error('Execution blocked: BACKTEST cannot transmit.');
  }
}

function assertIntent(intent: OrderIntent): void {
  assertFinitePositive('order notional', intent.notionalUsd);
  assertFinitePositive('entry price', intent.requestedPrice);
  assertFinitePositive('quantity', intent.quantity);
  assertFinitePositive('take-profit price', intent.exitPlan.takeProfitPrice);
  assertFinitePositive('trailing amount', intent.exitPlan.trailingAmount);
  if (intent.side === 'BUY' && intent.exitPlan.takeProfitPrice <= intent.requestedPrice) {
    throw new Error('Execution blocked: BUY take profit must exceed entry.');
  }
  if (intent.side === 'SELL' && intent.exitPlan.takeProfitPrice >= intent.requestedPrice) {
    throw new Error('Execution blocked: SELL take profit must be below entry.');
  }
}

function assertRisk(
  intent: OrderIntent,
  state: BrokerState | undefined,
  environment: ExecutionEnvironment
): void {
  assertIntent(intent);
  if (intent.notionalUsd > environment.maxOrderNotionalUsd) {
    throw new Error('Execution blocked: order notional limit exceeded.');
  }
  if (!state) return;
  if (state.currentPositionNotionalUsd + intent.notionalUsd > environment.maxPositionNotionalUsd) {
    throw new Error('Execution blocked: position notional limit exceeded.');
  }
  if (state.dailyLossUsd >= environment.maxDailyLossUsd) {
    throw new Error('Execution blocked: daily loss limit reached.');
  }
  if (state.openOrderCount >= environment.maxOpenOrders) {
    throw new Error('Execution blocked: open-order limit reached.');
  }
}

function isFresh(timestampMs: number, nowMs: number, maxAgeMs: number): boolean {
  const ageMs = nowMs - timestampMs;
  return Number.isFinite(timestampMs) && Number.isFinite(maxAgeMs) &&
    maxAgeMs >= 0 && ageMs >= 0 && ageMs <= maxAgeMs;
}

function assertBrokerReady(context: TradingContext): void {
  const state = context.brokerState;
  const nowMs = context.nowMs ?? Date.now();
  if (!state) throw new Error('Execution blocked: broker state is unavailable.');
  if (state.killSwitchActive) throw new Error('Execution blocked: kill switch is active.');
  if (
    state.connectedAccountId !== context.environment.expectedAccountId ||
    !context.environment.allowedAccountIds.has(state.connectedAccountId) ||
    state.accountClass !== 'LIVE'
  ) {
    throw new Error('Execution blocked: connected account is not approved for this mode.');
  }
  if (state.unresolvedOpenOrderMismatch || state.unresolvedCallbackGaps) {
    throw new Error('Execution blocked: broker reconciliation is unresolved.');
  }
  if (
    state.positionsReconciliationEpoch !== state.reconciliationEpoch ||
    state.openOrdersReconciliationEpoch !== state.reconciliationEpoch
  ) {
    throw new Error('Execution blocked: broker reconciliation epoch is incomplete.');
  }
  if (!isFresh(state.accountValuesUpdatedAtMs, nowMs, state.accountValuesMaxAgeMs)) {
    throw new Error('Execution blocked: broker account values are stale.');
  }
  if (!state.nextValidIdSynchronized) {
    throw new Error('Execution blocked: nextValidId is not synchronized.');
  }
  if (!isFresh(state.quoteUpdatedAtMs, nowMs, state.quoteMaxAgeMs)) {
    throw new Error('Execution blocked: market quote is stale.');
  }
  if (!state.marketDataHealthy || !state.cancellationPathHealthy) {
    throw new Error('Execution blocked: broker safety path is unhealthy.');
  }
}

function assertLiveAuthorization(context: TradingContext): void {
  const authorization = context.liveReleaseAuthorization;
  const nowMs = context.nowMs ?? Date.now();
  if (
    !authorization ||
    authorization.source !== 'separate-secret-store' ||
    authorization.accountId !== context.environment.expectedAccountId ||
    authorization.deploymentHash !== context.environment.deploymentHash ||
    authorization.issuedAtMs > nowMs ||
    authorization.expiresAtMs < nowMs ||
    authorization.expiresAtMs <= authorization.issuedAtMs ||
    authorization.expiresAtMs - authorization.issuedAtMs > LIVE_AUTHORIZATION_MAX_AGE_MS
  ) {
    throw new Error('Execution blocked: live release is not authorized.');
  }
}

function assertTransmissionReady(context: TradingContext): void {
  if (!context.environment.transmissionEnabled) {
    throw new Error('Execution blocked: transmission is disabled.');
  }
  if (context.intentReservationDurability !== 'DURABLE') {
    throw new Error('Execution blocked: durable intent reservation is required.');
  }
}

export function assertReservedLiveSubmissionReady(
  intent: OrderIntent,
  context: TradingContext
): void {
  assertEnvironment(context.environment);
  if (context.environment.mode !== 'LIVE' || context.environment.liveAuthority <= 0) {
    throw new Error('Execution blocked: new entry requires positive LIVE authority.');
  }
  assertRisk(intent, context.brokerState, context.environment);
  assertBrokerReady(context);
  assertLiveAuthorization(context);
  assertTransmissionReady(context);
}

async function buildAndReserveIntent(
  signal: TradingSignal,
  context: TradingContext
): Promise<OrderIntent> {
  assertEnvironment(context.environment);
  const built = context.dependencies.buildOrderIntent(signal);
  const intent = Object.freeze({
    ...built,
    exitPlan: Object.freeze({ ...built.exitPlan }),
    lineage: Object.freeze({ ...built.lineage }),
  });
  assertRisk(intent, context.brokerState, context.environment);
  const reservation = await context.dependencies.reserveIntent({
    accountId: context.environment.expectedAccountId,
    mode: context.environment.mode,
    intentId: intent.intentId,
    intent,
  });
  if (reservation === 'UNKNOWN') {
    throw new Error('Execution blocked: intent reservation state is unknown.');
  }
  if (reservation === 'DUPLICATE') {
    throw new Error('Execution blocked: duplicate order intent.');
  }

  return intent;
}

export async function processBacktestPreview(
  signal: TradingSignal,
  context: TradingContext
): Promise<{ status: 'PREVIEW_SAVED'; previewId: string }> {
  if (context.environment.mode !== 'BACKTEST') {
    throw new Error('Execution blocked: previews require the BACKTEST environment.');
  }
  const intent = await buildAndReserveIntent(signal, context);
  const result = await context.dependencies.savePreview({ ...intent, transmit: false });
  return { status: 'PREVIEW_SAVED', previewId: result.previewId };
}

export async function processSignal(
  signal: TradingSignal,
  context: TradingContext
): Promise<ExecutionResult> {
  assertEnvironment(context.environment);
  if (context.environment.mode === 'LIVE') {
    if (context.intentReservationDurability !== 'DURABLE') {
      throw new Error('Execution blocked: durable intent reservation is required.');
    }
  }
  const scaledQuantity = context.environment.mode === 'LIVE' &&
    context.environment.liveAuthority > 0 &&
    context.environment.liveAuthority < 1
    ? Math.floor(signal.quantity * context.environment.liveAuthority)
    : signal.quantity;
  if (scaledQuantity < 1) {
    throw new Error('Execution blocked: liveAuthority reduces quantity below one unit.');
  }
  const effectiveSignal = scaledQuantity === signal.quantity
    ? signal
    : { ...signal, quantity: scaledQuantity };
  const intent = await buildAndReserveIntent(effectiveSignal, context);

  if (context.environment.mode === 'BACKTEST') {
    const result = await context.dependencies.simulate({ ...intent, transmit: false });
    return { status: 'SIMULATED', orderId: result.orderId };
  }

  if (!context.environment.transmissionEnabled || context.environment.liveAuthority === 0) {
    await context.dependencies.enqueueObservationAudit({
      intent: { ...intent, transmit: false },
      liveAuthority: context.environment.liveAuthority,
      originalQuantity: signal.quantity,
      observedAt: new Date(context.nowMs ?? Date.now()),
    });
    return { status: 'OBSERVATION_RECORDED' };
  }

  assertReservedLiveSubmissionReady(intent, context);
  const result = await context.dependencies.submit({ ...intent, transmit: true });
  return result.status === 'ACKNOWLEDGED'
    ? { status: 'SUBMITTED', brokerOrderId: result.brokerOrderId }
    : { status: 'RECONCILIATION_REQUIRED', executionAttemptId: result.executionAttemptId };
}

export class InMemoryIntentRegistry {
  readonly #intentIds = new Set<string>();

  reserve(reservation: IntentReservation): IntentReservationResult {
    const key = `${reservation.accountId}\u0000${reservation.mode}\u0000${reservation.intentId}`;
    if (this.#intentIds.has(key)) return 'DUPLICATE';
    this.#intentIds.add(key);
    return 'RESERVED';
  }
}