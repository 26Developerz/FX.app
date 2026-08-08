export type CounterfactualResolution =
  | 'PENDING'
  | 'RESOLVED_STOP'
  | 'RESOLVED_TARGET'
  | 'UNRESOLVED_TIMEOUT'
  | 'AMBIGUOUS_PATH'
  | 'INVALID_INPUT';

export interface CounterfactualAdvice {
  adviceId: string;
  pair: string;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  initialStopLoss: number;
  initialTakeProfit: number;
  advisedAt: number;
  expiresAt: number;
  patternDocumentId: string | null;
  structuralDocumentId: string | null;
}

export interface CounterfactualQuote {
  bid: number;
  ask: number;
  timestamp: number;
}

export interface CounterfactualResult {
  resolution: CounterfactualResolution;
  vetoAccurate: boolean | null;
  falseVeto: boolean | null;
  simulatedGrossPips: number | null;
  resolvedAt: number | null;
}

export interface CounterfactualBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface CounterfactualBarResult extends CounterfactualResult {
  evaluatedBarCount: number;
  resolvedBarIndex: number | null;
  maximumFavorableExcursionR: number;
  maximumAdverseExcursionR: number;
}

export interface CounterfactualMetricsSummary {
  totalObservations: number;
  resolvedObservations: number;
  provenVetoCount: number;
  falseVetoCount: number;
  pendingCount: number;
  timeoutCount: number;
  ambiguousCount: number;
  invalidCount: number;
  vetoPrecisionPercentage: number | null;
  falseVetoRatePercentage: number | null;
  timeoutRatePercentage: number | null;
}

export const COUNTERFACTUAL_MAX_FIVE_MINUTE_BARS = 288;

function invalidResult(): CounterfactualResult {
  return {
    resolution: 'INVALID_INPUT',
    vetoAccurate: null,
    falseVeto: null,
    simulatedGrossPips: null,
    resolvedAt: null,
  };
}

function validAdvice(advice: CounterfactualAdvice): boolean {
  const compactPair = advice.pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!advice.adviceId.trim() || !/^[A-Z]{6}$/.test(compactPair)) return false;
  if (![advice.entryPrice, advice.initialStopLoss, advice.initialTakeProfit]
    .every((value) => Number.isFinite(value) && value > 0)) return false;
  if (!Number.isSafeInteger(advice.advisedAt) || !Number.isSafeInteger(advice.expiresAt)) {
    return false;
  }
  if (advice.expiresAt <= advice.advisedAt) return false;
  return advice.direction === 'BUY'
    ? advice.initialStopLoss < advice.entryPrice &&
      advice.initialTakeProfit > advice.entryPrice
    : advice.initialStopLoss > advice.entryPrice &&
      advice.initialTakeProfit < advice.entryPrice;
}

function grossPipsAtBarrier(
  advice: CounterfactualAdvice,
  barrier: number,
  pipSize: number
): number {
  const grossPips = advice.direction === 'BUY'
    ? (barrier - advice.entryPrice) / pipSize
    : (advice.entryPrice - barrier) / pipSize;
  return Number(grossPips.toFixed(1));
}

export function evaluateVetoCounterfactual(
  advice: CounterfactualAdvice,
  subsequentQuotes: readonly CounterfactualQuote[]
): CounterfactualResult {
  if (!validAdvice(advice)) return invalidResult();

  const compactPair = advice.pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  const pipSize = compactPair.endsWith('JPY') ? 0.01 : 0.0001;
  let previousTimestamp = Number.NEGATIVE_INFINITY;

  for (const quote of subsequentQuotes) {
    if (
      !Number.isFinite(quote.bid) || quote.bid <= 0 ||
      !Number.isFinite(quote.ask) || quote.ask <= 0 ||
      !Number.isSafeInteger(quote.timestamp) ||
      quote.ask < quote.bid ||
      quote.timestamp < previousTimestamp
    ) return invalidResult();
    previousTimestamp = quote.timestamp;

    if (quote.timestamp < advice.advisedAt) continue;
    if (quote.timestamp > advice.expiresAt) break;

    const stopHit = advice.direction === 'BUY'
      ? quote.bid <= advice.initialStopLoss
      : quote.ask >= advice.initialStopLoss;
    const targetHit = advice.direction === 'BUY'
      ? quote.bid >= advice.initialTakeProfit
      : quote.ask <= advice.initialTakeProfit;

    if (stopHit && targetHit) {
      return {
        resolution: 'AMBIGUOUS_PATH',
        vetoAccurate: null,
        falseVeto: null,
        simulatedGrossPips: null,
        resolvedAt: quote.timestamp,
      };
    }
    if (stopHit) {
      return {
        resolution: 'RESOLVED_STOP',
        vetoAccurate: true,
        falseVeto: false,
        simulatedGrossPips: grossPipsAtBarrier(advice, advice.initialStopLoss, pipSize),
        resolvedAt: quote.timestamp,
      };
    }
    if (targetHit) {
      return {
        resolution: 'RESOLVED_TARGET',
        vetoAccurate: false,
        falseVeto: true,
        simulatedGrossPips: grossPipsAtBarrier(advice, advice.initialTakeProfit, pipSize),
        resolvedAt: quote.timestamp,
      };
    }
  }

  return {
    resolution: 'UNRESOLVED_TIMEOUT',
    vetoAccurate: null,
    falseVeto: null,
    simulatedGrossPips: null,
    resolvedAt: null,
  };
}

export function evaluateVetoCounterfactualBars(
  advice: CounterfactualAdvice,
  subsequentBars: readonly CounterfactualBar[]
): CounterfactualBarResult {
  if (!validAdvice(advice)) {
    return {
      ...invalidResult(),
      evaluatedBarCount: 0,
      resolvedBarIndex: null,
      maximumFavorableExcursionR: 0,
      maximumAdverseExcursionR: 0,
    };
  }

  const compactPair = advice.pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  const pipSize = compactPair.endsWith('JPY') ? 0.01 : 0.0001;
  const evaluationLength = Math.min(
    subsequentBars.length,
    COUNTERFACTUAL_MAX_FIVE_MINUTE_BARS
  );
  const initialRisk = Math.abs(advice.entryPrice - advice.initialStopLoss);
  let maximumFavorableExcursionR = 0;
  let maximumAdverseExcursionR = 0;

  for (let index = 0; index < evaluationLength; index += 1) {
    const bar = subsequentBars[index];
    if (
      ![bar.open, bar.high, bar.low, bar.close]
        .every((value) => Number.isFinite(value) && value > 0) ||
      bar.high < Math.max(bar.open, bar.close, bar.low) ||
      bar.low > Math.min(bar.open, bar.close, bar.high)
    ) {
      return {
        ...invalidResult(),
        evaluatedBarCount: index,
        resolvedBarIndex: null,
        maximumFavorableExcursionR,
        maximumAdverseExcursionR,
      };
    }

    const favorablePrice = advice.direction === 'BUY' ? bar.high : bar.low;
    const adversePrice = advice.direction === 'BUY' ? bar.low : bar.high;
    const favorableR = advice.direction === 'BUY'
      ? (favorablePrice - advice.entryPrice) / initialRisk
      : (advice.entryPrice - favorablePrice) / initialRisk;
    const adverseR = advice.direction === 'BUY'
      ? (adversePrice - advice.entryPrice) / initialRisk
      : (advice.entryPrice - adversePrice) / initialRisk;
    maximumFavorableExcursionR = Math.max(maximumFavorableExcursionR, favorableR);
    maximumAdverseExcursionR = Math.min(maximumAdverseExcursionR, adverseR);

    const stopHit = advice.direction === 'BUY'
      ? bar.low <= advice.initialStopLoss
      : bar.high >= advice.initialStopLoss;
    const targetHit = advice.direction === 'BUY'
      ? bar.high >= advice.initialTakeProfit
      : bar.low <= advice.initialTakeProfit;

    if (stopHit && targetHit) {
      return {
        resolution: 'AMBIGUOUS_PATH',
        vetoAccurate: null,
        falseVeto: null,
        simulatedGrossPips: null,
        resolvedAt: null,
        evaluatedBarCount: index + 1,
        resolvedBarIndex: index,
        maximumFavorableExcursionR,
        maximumAdverseExcursionR,
      };
    }
    if (stopHit || targetHit) {
      const barrier = stopHit ? advice.initialStopLoss : advice.initialTakeProfit;
      return {
        resolution: stopHit ? 'RESOLVED_STOP' : 'RESOLVED_TARGET',
        vetoAccurate: stopHit,
        falseVeto: targetHit,
        simulatedGrossPips: grossPipsAtBarrier(advice, barrier, pipSize),
        resolvedAt: null,
        evaluatedBarCount: index + 1,
        resolvedBarIndex: index,
        maximumFavorableExcursionR,
        maximumAdverseExcursionR,
      };
    }
  }

  return {
    resolution: subsequentBars.length >= COUNTERFACTUAL_MAX_FIVE_MINUTE_BARS
      ? 'UNRESOLVED_TIMEOUT'
      : 'PENDING',
    vetoAccurate: null,
    falseVeto: null,
    simulatedGrossPips: null,
    resolvedAt: null,
    evaluatedBarCount: evaluationLength,
    resolvedBarIndex: null,
    maximumFavorableExcursionR,
    maximumAdverseExcursionR,
  };
}

export function summarizeCounterfactualResults(
  results: readonly CounterfactualResult[]
): CounterfactualMetricsSummary {
  const provenVetoCount = results.filter(
    ({ resolution }) => resolution === 'RESOLVED_STOP'
  ).length;
  const falseVetoCount = results.filter(
    ({ resolution }) => resolution === 'RESOLVED_TARGET'
  ).length;
  const pendingCount = results.filter(({ resolution }) => resolution === 'PENDING').length;
  const timeoutCount = results.filter(
    ({ resolution }) => resolution === 'UNRESOLVED_TIMEOUT'
  ).length;
  const ambiguousCount = results.filter(
    ({ resolution }) => resolution === 'AMBIGUOUS_PATH'
  ).length;
  const invalidCount = results.filter(
    ({ resolution }) => resolution === 'INVALID_INPUT'
  ).length;
  const resolvedObservations = provenVetoCount + falseVetoCount;
  const percentage = (count: number, total: number) => total > 0
    ? Number(((count / total) * 100).toFixed(1))
    : null;

  return {
    totalObservations: results.length,
    resolvedObservations,
    provenVetoCount,
    falseVetoCount,
    pendingCount,
    timeoutCount,
    ambiguousCount,
    invalidCount,
    vetoPrecisionPercentage: percentage(provenVetoCount, resolvedObservations),
    falseVetoRatePercentage: percentage(falseVetoCount, resolvedObservations),
    timeoutRatePercentage: percentage(timeoutCount, results.length),
  };
}
