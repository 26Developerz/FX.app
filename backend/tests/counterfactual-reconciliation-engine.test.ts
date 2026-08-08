import { describe, expect, test } from 'bun:test';
import {
  COUNTERFACTUAL_MAX_FIVE_MINUTE_BARS,
  evaluateVetoCounterfactual,
  evaluateVetoCounterfactualBars,
  summarizeCounterfactualResults,
  type CounterfactualAdvice,
} from '../src/services/counterfactual-reconciliation-engine';

const buyAdvice: CounterfactualAdvice = {
  adviceId: 'advice-1',
  pair: 'EUR/USD',
  direction: 'BUY',
  entryPrice: 1.1,
  initialStopLoss: 1.099,
  initialTakeProfit: 1.102,
  advisedAt: 1_000,
  expiresAt: 10_000,
  patternDocumentId: 'pattern-1',
  structuralDocumentId: 'structure-1',
};

describe('evaluateVetoCounterfactual', () => {
  test('marks a stopped BUY candidate as an accurate veto', () => {
    expect(evaluateVetoCounterfactual(buyAdvice, [
      { bid: 1.1001, ask: 1.1002, timestamp: 2_000 },
      { bid: 1.0989, ask: 1.099, timestamp: 3_000 },
    ])).toEqual({
      resolution: 'RESOLVED_STOP',
      vetoAccurate: true,
      falseVeto: false,
      simulatedGrossPips: -10,
      resolvedAt: 3_000,
    });
  });

  test('marks a profitable JPY SELL candidate as a false veto', () => {
    expect(evaluateVetoCounterfactual({
      ...buyAdvice,
      adviceId: 'advice-2',
      pair: 'USD/JPY',
      direction: 'SELL',
      entryPrice: 150,
      initialStopLoss: 150.2,
      initialTakeProfit: 149.6,
    }, [
      { bid: 149.59, ask: 149.6, timestamp: 2_000 },
    ])).toMatchObject({
      resolution: 'RESOLVED_TARGET',
      vetoAccurate: false,
      falseVeto: true,
      simulatedGrossPips: 40,
    });
  });

  test('ignores pre-advice quotes and leaves an expired path unresolved', () => {
    expect(evaluateVetoCounterfactual(buyAdvice, [
      { bid: 1.098, ask: 1.0981, timestamp: 500 },
      { bid: 1.1001, ask: 1.1002, timestamp: 2_000 },
      { bid: 1.102, ask: 1.1021, timestamp: 11_000 },
    ])).toMatchObject({
      resolution: 'UNRESOLVED_TIMEOUT',
      vetoAccurate: null,
      falseVeto: null,
    });
  });

  test('rejects malformed advice and non-chronological quotes', () => {
    expect(evaluateVetoCounterfactual({
      ...buyAdvice,
      initialStopLoss: 1.101,
    }, [])).toMatchObject({ resolution: 'INVALID_INPUT' });

    expect(evaluateVetoCounterfactual(buyAdvice, [
      { bid: 1.1001, ask: 1.1002, timestamp: 3_000 },
      { bid: 1.1002, ask: 1.1003, timestamp: 2_000 },
    ])).toMatchObject({ resolution: 'INVALID_INPUT' });
  });
});

describe('evaluateVetoCounterfactualBars', () => {
  const neutralBar = { open: 1.1, high: 1.101, low: 1.0995, close: 1.1005 };

  test('keeps an incomplete five-minute horizon pending', () => {
    expect(evaluateVetoCounterfactualBars(buyAdvice, [neutralBar])).toMatchObject({
      resolution: 'PENDING',
      evaluatedBarCount: 1,
      resolvedBarIndex: null,
    });
  });

  test('times out only after the bounded 288-bar horizon', () => {
    const bars = Array.from(
      { length: COUNTERFACTUAL_MAX_FIVE_MINUTE_BARS },
      () => neutralBar
    );
    expect(evaluateVetoCounterfactualBars(buyAdvice, bars)).toMatchObject({
      resolution: 'UNRESOLVED_TIMEOUT',
      evaluatedBarCount: 288,
    });
  });

  test('does not guess event order when one midpoint bar spans both barriers', () => {
    expect(evaluateVetoCounterfactualBars(buyAdvice, [{
      open: 1.1,
      high: 1.103,
      low: 1.098,
      close: 1.101,
    }])).toMatchObject({
      resolution: 'AMBIGUOUS_PATH',
      vetoAccurate: null,
      falseVeto: null,
      resolvedBarIndex: 0,
    });
  });

  test('uses pair-aware pip sizing and rejects invalid OHLC bars', () => {
    expect(evaluateVetoCounterfactualBars({
      ...buyAdvice,
      pair: 'USD/JPY',
      direction: 'SELL',
      entryPrice: 150,
      initialStopLoss: 150.2,
      initialTakeProfit: 149.6,
    }, [{ open: 150, high: 150.1, low: 149.5, close: 149.7 }])).toMatchObject({
      resolution: 'RESOLVED_TARGET',
      simulatedGrossPips: 40,
    });

    expect(evaluateVetoCounterfactualBars(buyAdvice, [{
      open: 1.1,
      high: 1.099,
      low: 1.098,
      close: 1.1005,
    }])).toMatchObject({ resolution: 'INVALID_INPUT' });
  });
});

describe('summarizeCounterfactualResults', () => {
  test('calculates veto precision only from resolved stop and target outcomes', () => {
    const summary = summarizeCounterfactualResults([
      evaluateVetoCounterfactualBars(buyAdvice, [{
        open: 1.1, high: 1.1005, low: 1.0985, close: 1.099,
      }]),
      evaluateVetoCounterfactualBars(buyAdvice, [{
        open: 1.1, high: 1.1025, low: 1.0995, close: 1.102,
      }]),
      evaluateVetoCounterfactualBars(buyAdvice, []),
    ]);

    expect(summary).toMatchObject({
      totalObservations: 3,
      resolvedObservations: 2,
      provenVetoCount: 1,
      falseVetoCount: 1,
      pendingCount: 1,
      vetoPrecisionPercentage: 50,
      falseVetoRatePercentage: 50,
      timeoutRatePercentage: 0,
    });
  });
});