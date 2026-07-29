export type PositionSide = 'LONG' | 'SHORT';

export interface ExecutableQuote {
  bid: number;
  ask: number;
}

export interface RiskLevels {
  stopLossPrice: number;
  takeProfitPrice: number;
}

export interface CushionedRiskLevels extends RiskLevels {
  stopDistance: number;
}

export interface PullbackRiskRules {
  side: PositionSide;
  entryPrice: number;
  pullbackExtreme: number;
  brokerMinimumStopDistance: number;
  displayPrecision: number;
}

export interface OrderUnitRules {
  configuredUnits: number;
  minimumTradeSize: number;
  tradeUnitsPrecision: number;
  maximumOrderUnits?: number;
  maximumPositionSize?: number;
}

export interface FixedValueOrderUnitRules {
  targetHomeValue: number;
  entryPrice: number;
  quoteToHomeConversionFactor: number;
  minimumTradeSize: number;
  tradeUnitsPrecision: number;
  maximumOrderUnits?: number;
  maximumPositionSize?: number;
}

const STOP_LOSS_RATE = 0.01;
const TAKE_PROFIT_RATE = STOP_LOSS_RATE * 3;
const TRAILING_RATE = 0.01;

export function getEntryPrice(
  side: PositionSide,
  quote: ExecutableQuote
): number {
  return side === 'LONG' ? quote.ask : quote.bid;
}

export function getExitPrice(
  side: PositionSide,
  quote: ExecutableQuote
): number {
  return side === 'LONG' ? quote.bid : quote.ask;
}

export function toSignedUnits(side: PositionSide, units: number): number {
  if (!Number.isFinite(units) || units <= 0) {
    throw new Error('Trade units must be positive and finite');
  }
  return side === 'LONG' ? units : -units;
}

export function resolveOrderUnits(rules: OrderUnitRules): number | null {
  if (
    !Number.isFinite(rules.minimumTradeSize) ||
    rules.minimumTradeSize <= 0 ||
    !Number.isInteger(rules.tradeUnitsPrecision) ||
    rules.tradeUnitsPrecision < 0 ||
    rules.tradeUnitsPrecision > 15
  ) {
    throw new Error('Invalid OANDA trade-unit rules');
  }

  const requestedUnits =
    Number.isFinite(rules.configuredUnits) && rules.configuredUnits > 0
      ? rules.configuredUnits
      : rules.minimumTradeSize;
  const scale = 10 ** rules.tradeUnitsPrecision;
  const units =
    Math.ceil(Math.max(requestedUnits, rules.minimumTradeSize) * scale - 1e-9) /
    scale;
  const activeMaximums = [
    rules.maximumOrderUnits,
    rules.maximumPositionSize,
  ].filter((maximum): maximum is number =>
    Number.isFinite(maximum) && maximum! > 0
  );

  return activeMaximums.some((maximum) => units > maximum) ? null : units;
}

export interface OandaHomeConversion {
  currency?: string;
  positionValue?: string;
}

export function getInstrumentQuoteCurrency(instrument: string): string | null {
  const normalizedInstrument = instrument.trim().toUpperCase();
  if (normalizedInstrument.includes('_')) {
    return normalizedInstrument.split('_').at(-1) || null;
  }
  return normalizedInstrument.endsWith('.US') ? 'USD' : null;
}

export function resolveConservativeCrossRate(
  directQuote: ExecutableQuote | undefined,
  reverseQuote: ExecutableQuote | undefined
): number | null {
  if (
    directQuote &&
    Number.isFinite(directQuote.ask) &&
    directQuote.ask > 0
  ) {
    return directQuote.ask;
  }
  if (
    reverseQuote &&
    Number.isFinite(reverseQuote.bid) &&
    reverseQuote.bid > 0
  ) {
    return 1 / reverseQuote.bid;
  }
  return null;
}

export function resolveQuoteToHomeConversionFactor(
  instrument: string,
  accountHomeCurrency: string,
  quoteHomeConversionFactor: string | undefined,
  homeConversions: OandaHomeConversion[] | undefined
): number | null {
  const directFactor = Number.parseFloat(quoteHomeConversionFactor || '');
  if (Number.isFinite(directFactor) && directFactor > 0) return directFactor;

  const quoteCurrency = getInstrumentQuoteCurrency(instrument);
  if (!quoteCurrency) return null;

  const homeConversion = homeConversions?.find(
    (conversion) => conversion.currency?.toUpperCase() === quoteCurrency
  );
  const positionValue = Number.parseFloat(homeConversion?.positionValue || '');
  if (Number.isFinite(positionValue) && positionValue > 0) return positionValue;

  return quoteCurrency === accountHomeCurrency.toUpperCase() ? 1 : null;
}

export function resolveFixedValueOrderUnits(
  rules: FixedValueOrderUnitRules
): number | null {
  if (
    !Number.isFinite(rules.targetHomeValue) ||
    rules.targetHomeValue <= 0 ||
    !Number.isFinite(rules.entryPrice) ||
    rules.entryPrice <= 0 ||
    !Number.isFinite(rules.quoteToHomeConversionFactor) ||
    rules.quoteToHomeConversionFactor <= 0 ||
    !Number.isFinite(rules.minimumTradeSize) ||
    rules.minimumTradeSize <= 0 ||
    !Number.isInteger(rules.tradeUnitsPrecision) ||
    rules.tradeUnitsPrecision < 0 ||
    rules.tradeUnitsPrecision > 15
  ) {
    throw new Error('Invalid fixed-value OANDA trade-unit rules');
  }

  const targetHomeValue = rules.targetHomeValue;
  const homeValuePerUnit =
    rules.entryPrice * rules.quoteToHomeConversionFactor;
  const scale = 10 ** rules.tradeUnitsPrecision;
  const roundedDownUnits =
    Math.floor((targetHomeValue / homeValuePerUnit) * scale + 1e-9) / scale;
  const minimumFitsAllocation =
    rules.minimumTradeSize * homeValuePerUnit <=
    targetHomeValue + targetHomeValue * 1e-9;
  const units =
    roundedDownUnits < rules.minimumTradeSize && minimumFitsAllocation
      ? rules.minimumTradeSize
      : roundedDownUnits;
  const activeMaximums = [
    rules.maximumOrderUnits,
    rules.maximumPositionSize,
  ].filter((maximum): maximum is number =>
    Number.isFinite(maximum) && maximum! > 0
  );

  if (
    units < rules.minimumTradeSize ||
    activeMaximums.some((maximum) => units > maximum)
  ) {
    return null;
  }

  return units;
}

export function formatSignedUnits(
  side: PositionSide,
  units: number,
  precision: number
): string {
  if (!Number.isInteger(precision) || precision < 0 || precision > 15) {
    throw new Error('Trade-unit precision must be an integer from 0 to 15');
  }

  return toSignedUnits(side, units).toFixed(precision);
}

export function isOandaPriceTradeable(
  tradeable?: boolean,
  status?: string
): boolean {
  return (
    tradeable !== false &&
    (!status || status.toLowerCase() === 'tradeable')
  );
}

export function calculateRiskLevels(
  side: PositionSide,
  entryPrice: number
): RiskLevels {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    throw new Error('Entry price must be positive and finite');
  }

  return side === 'LONG'
    ? {
        stopLossPrice: entryPrice * (1 - STOP_LOSS_RATE),
        takeProfitPrice: entryPrice * (1 + TAKE_PROFIT_RATE),
      }
    : {
        stopLossPrice: entryPrice * (1 + STOP_LOSS_RATE),
        takeProfitPrice: entryPrice * (1 - TAKE_PROFIT_RATE),
      };
}

export function calculateCushionedRiskLevels(
  side: PositionSide,
  entryPrice: number,
  brokerMinimumStopDistance: number,
  displayPrecision: number
): CushionedRiskLevels {
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(brokerMinimumStopDistance) ||
    brokerMinimumStopDistance < 0 ||
    !Number.isInteger(displayPrecision) ||
    displayPrecision < 0 ||
    displayPrecision > 15
  ) {
    throw new Error('Invalid broker-cushioned risk rules');
  }

  const priceTick = 10 ** -displayPrecision;
  const cushionedBrokerMinimum = Math.max(
    brokerMinimumStopDistance * 1.05,
    brokerMinimumStopDistance + 2 * priceTick
  );
  const rawStopDistance = Math.max(
    entryPrice * STOP_LOSS_RATE,
    cushionedBrokerMinimum
  );
  const scale = 10 ** displayPrecision;
  const stopDistance = Math.ceil(rawStopDistance * scale - 1e-9) / scale;
  const rewardDistance = stopDistance * 3;

  return side === 'LONG'
    ? {
        stopDistance,
        stopLossPrice: entryPrice - stopDistance,
        takeProfitPrice: entryPrice + rewardDistance,
      }
    : {
        stopDistance,
        stopLossPrice: entryPrice + stopDistance,
        takeProfitPrice: entryPrice - rewardDistance,
      };
}

export function calculatePullbackRiskLevels(
  rules: PullbackRiskRules
): CushionedRiskLevels | null {
  const {
    side,
    entryPrice,
    pullbackExtreme,
    brokerMinimumStopDistance,
    displayPrecision,
  } = rules;
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(pullbackExtreme) ||
    pullbackExtreme <= 0 ||
    !Number.isFinite(brokerMinimumStopDistance) ||
    brokerMinimumStopDistance < 0 ||
    !Number.isInteger(displayPrecision) ||
    displayPrecision < 0 ||
    displayPrecision > 15
  ) {
    throw new Error('Invalid pullback-candle risk rules');
  }

  const scale = 10 ** displayPrecision;
  const roundedExtreme = Math.round(pullbackExtreme * scale) / scale;
  const stopLossPrice = Number(
    (side === 'LONG'
      ? (roundedExtreme * scale - 1) / scale
      : (roundedExtreme * scale + 1) / scale
    ).toFixed(displayPrecision)
  );
  const stopDistance =
    side === 'LONG'
      ? entryPrice - stopLossPrice
      : stopLossPrice - entryPrice;

  if (stopDistance <= 0 || stopDistance < brokerMinimumStopDistance) {
    return null;
  }

  const rewardDistance = stopDistance * 3;
  return {
    stopDistance,
    stopLossPrice,
    takeProfitPrice: Number(
      (side === 'LONG'
        ? entryPrice + rewardDistance
        : entryPrice - rewardDistance
      ).toFixed(displayPrecision)
    ),
  };
}

export function calculateFeeAdjustedBreakeven(
  side: PositionSide,
  entryPrice: number,
  roundTripFeeRate: number
): number {
  if (
    !Number.isFinite(roundTripFeeRate) ||
    roundTripFeeRate < 0 ||
    roundTripFeeRate >= 1
  ) {
    throw new Error('Round-trip fee rate must be between 0 and 1');
  }

  return side === 'LONG'
    ? entryPrice * (1 + roundTripFeeRate)
    : entryPrice * (1 - roundTripFeeRate);
}

export function calculatePositiveTrailDistance(
  side: PositionSide,
  entryPrice: number,
  executableExitPrice: number,
  spreadDistance: number,
  requestedTrailDistance: number,
  bufferDistance: number,
  brokerMinimumTrailDistance: number
): number | null {
  const distances = [
    spreadDistance,
    requestedTrailDistance,
    bufferDistance,
    brokerMinimumTrailDistance,
  ];
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(executableExitPrice) ||
    executableExitPrice <= 0 ||
    distances.some((distance) => !Number.isFinite(distance) || distance < 0)
  ) {
    throw new Error('Positive trailing-stop prices and distances must be valid');
  }

  const trailDistance = Math.max(
    requestedTrailDistance,
    brokerMinimumTrailDistance
  );
  if (trailDistance <= 0) {
    throw new Error('Positive trailing-stop distance must be greater than zero');
  }

  const activationDistance = spreadDistance + trailDistance + bufferDistance;
  const activated =
    side === 'LONG'
      ? executableExitPrice >= entryPrice + activationDistance
      : executableExitPrice <= entryPrice - activationDistance;

  return activated ? trailDistance : null;
}

export function calculateTightenedTrailingStop(
  side: PositionSide,
  entryPrice: number,
  executableExitPrice: number,
  currentStopLossPrice: number,
  roundTripFeeRate: number
): number | null {
  if (
    !Number.isFinite(executableExitPrice) ||
    executableExitPrice <= 0 ||
    !Number.isFinite(currentStopLossPrice) ||
    currentStopLossPrice <= 0
  ) {
    throw new Error('Trailing-stop prices must be positive and finite');
  }

  const breakevenPrice = calculateFeeAdjustedBreakeven(
    side,
    entryPrice,
    roundTripFeeRate
  );
  const activated =
    side === 'LONG'
      ? executableExitPrice > breakevenPrice
      : executableExitPrice < breakevenPrice;
  if (!activated) return null;

  const trailingCandidate =
    side === 'LONG'
      ? executableExitPrice * (1 - TRAILING_RATE)
      : executableExitPrice * (1 + TRAILING_RATE);
  const desiredStop =
    side === 'LONG'
      ? Math.max(breakevenPrice, trailingCandidate)
      : Math.min(breakevenPrice, trailingCandidate);
  const tightensStop =
    side === 'LONG'
      ? desiredStop > currentStopLossPrice
      : desiredStop < currentStopLossPrice;

  return tightensStop ? desiredStop : null;
}