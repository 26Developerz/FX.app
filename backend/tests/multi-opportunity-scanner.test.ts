import { describe, expect, test } from 'bun:test';
import {
  AdvisoryOpportunityLockRegistry,
  buildMarketFeatureSnapshot,
  detectOpportunities,
  rankCandidates,
  scanMarket,
} from '../src/services/multi-opportunity-scanner';
import { TechnicalIndicatorEngine } from '../src/services/technical-indicator-engine';
import type { RawCandle } from '../src/services/market-pattern-advisor';

function candles(count = 40, start = 1.08, step = 0.0002): RawCandle[] {
  return Array.from({ length: count }, (_, index) => {
    const open = start + index * step;
    const close = open + step * 0.8;
    return { open, high: close + 0.0001, low: open - 0.0001, close };
  });
}

function input(overrides: Partial<Parameters<typeof scanMarket>[0]> = {}) {
  const fiveMinuteCandles = overrides.fiveMinuteCandles ?? candles();
  const oneHourCloses = overrides.oneHourCloses ?? Array.from(
    { length: 220 },
    (_, index) => 1.04 + index * 0.0002
  );
  const marketEventTime = new Date('2026-08-06T12:00:00.000Z');
  return {
    pair: 'EUR/USD',
    oneHourCloses,
    fiveMinuteCandles,
    bid: fiveMinuteCandles.at(-1)!.close,
    ask: fiveMinuteCandles.at(-1)!.close + 0.0001,
    marketEventTime,
    receivedAt: new Date(marketEventTime.getTime() + 100),
    calculatedAt: new Date(marketEventTime.getTime() + 200),
    ...overrides,
  };
}

describe('multi-opportunity scanner', () => {
  test('preserves the existing EMA trend authority in an immutable snapshot', () => {
    const scannerInput = input();
    const snapshot = buildMarketFeatureSnapshot(scannerInput);
    expect(snapshot.trendDirection).toBe(TechnicalIndicatorEngine.checkTrendAlignment(
      scannerInput.oneHourCloses,
      scannerInput.fiveMinuteCandles.map((candle) => candle.close)
    ));
    expect(snapshot.trendDirection).toBe('LONG_ONLY');
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.zones)).toBe(true);
    expect(snapshot.marketState.normalizedCandles).toHaveLength(30);
    expect(snapshot.marketState.candleWindows5m['5'].rawSignature).toHaveLength(30);
    expect(snapshot.marketState.macro.available).toBe(false);
    expect(snapshot.marketState.news.available).toBe(false);
    expect(snapshot.featureHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(buildMarketFeatureSnapshot(scannerInput).featureHash).toBe(snapshot.featureHash);
  });

  test('hashes normalized features canonically across object key order', () => {
    const first = buildMarketFeatureSnapshot(input({
      currencyMacroStates: {
        EUR: {
          inflationTrend: 1, inflationSurprise: 0, policyRate: 2, rateMomentum: 0,
          centralBankBias: 0, growthTrend: 0, growthSurprise: 0, employmentTrend: 0,
          wagePressure: 0, yield2y: 0, yield10y: 0, economicSurprise: 0,
          firstKnownAt: '2026-08-06T11:00:00.000Z',
        },
      },
    }));
    const second = buildMarketFeatureSnapshot(input({
      currencyMacroStates: {
        EUR: {
          firstKnownAt: '2026-08-06T11:00:00.000Z', economicSurprise: 0, yield10y: 0,
          yield2y: 0, wagePressure: 0, employmentTrend: 0, growthSurprise: 0,
          growthTrend: 0, centralBankBias: 0, rateMomentum: 0, policyRate: 2,
          inflationSurprise: 0, inflationTrend: 1,
        },
      },
    }));
    expect(second.featureHash).toBe(first.featureHash);
  });

  test('normalizes candle geometry and treats Heikin-Ashi disagreement as evidence', () => {
    const base = buildMarketFeatureSnapshot(input());
    const snapshot = Object.freeze({
      ...base,
      heikinAshiPattern: 'REGIME:BEARISH_CONTINUATION_STRONG' as const,
    });
    const continuation = detectOpportunities(snapshot)
      .find((candidate) => candidate.setupType === 'TREND_CONTINUATION');
    expect(continuation?.hardBlockReasons).not.toContain('HEIKIN_ASHI_CONFLICT');
    expect(continuation?.advisoryWarnings).toContain('HEIKIN_ASHI_DISAGREEMENT');
    expect(snapshot.marketState.normalizedCandles.every((candle) =>
      Number.isFinite(candle.bodyAtr) && candle.bodyAtr >= 0)).toBe(true);
  });

  test('rejects macro state that was not known at decision time', () => {
    const future = '2026-08-07T12:00:00.000Z';
    const macro = {
      inflationTrend: 0,
      inflationSurprise: 0,
      policyRate: 0,
      rateMomentum: 0,
      centralBankBias: 0,
      growthTrend: 0,
      growthSurprise: 0,
      employmentTrend: 0,
      wagePressure: 0,
      yield2y: 0,
      yield10y: 0,
      economicSurprise: 0,
      firstKnownAt: future,
    };
    expect(() => buildMarketFeatureSnapshot(input({
      currencyMacroStates: { EUR: macro, USD: macro },
    }))).toThrow('Macro state was not known');
  });

  test('emits trend continuation without constructing an order intent', () => {
    const result = scanMarket(input());
    const trend = result.candidates.find((candidate) => candidate.setupType === 'TREND_CONTINUATION');
    expect(trend?.side).toBe('BUY');
    expect(trend?.hardBlockReasons).toEqual([]);
    expect(trend).not.toHaveProperty('quantity');
    expect(trend).not.toHaveProperty('transmit');
  });

  test('invalidates every new entry during a volatility shock', () => {
    const shockCandles = candles();
    const previous = shockCandles.at(-2)!.close;
    shockCandles[shockCandles.length - 1] = {
      open: previous,
      high: previous + 0.01,
      low: previous - 0.01,
      close: previous + 0.008,
    };
    const snapshot = buildMarketFeatureSnapshot(input({
      fiveMinuteCandles: shockCandles,
      bid: previous + 0.008,
      ask: previous + 0.0081,
    }));
    expect(snapshot.volatilityRegime).toBe('SHOCK');
    expect(detectOpportunities(snapshot).every((candidate) =>
      candidate.hardBlockReasons.includes('VOLATILITY_SHOCK'))).toBe(true);
  });

  test('keeps transition pullbacks watching until strong cached evidence permits reduced risk', () => {
    const fiveMinuteCandles = Array.from({ length: 40 }, (_, index) => {
      const open = 1.09 - index * 0.00006 + Math.sin(index * Math.PI / 3) * 0.00015;
      const close = 1.09 - (index + 1) * 0.00006 + Math.sin((index + 1) * Math.PI / 3) * 0.00015;
      return {
        open,
        high: Math.max(open, close) + 0.00005,
        low: Math.min(open, close) - 0.00005,
        close,
      };
    });
    const base = buildMarketFeatureSnapshot(input({
      fiveMinuteCandles,
      bid: 1.08770,
      ask: 1.08780,
    }));
    const support = base.zones.find((zone) => zone.type === 'SUPPORT')!;
    const snapshot = Object.freeze({
      ...base,
      heikinAshiPattern: 'REGIME:BULLISH_CONTINUATION_STRONG' as const,
      zones: Object.freeze([Object.freeze({ ...support, strengthScore: 0.8 })]),
    });

    expect(snapshot.macroDirection).toBe('BULLISH');
    expect(snapshot.microDirection).toBe('BEARISH');
    expect(snapshot.trendEvidence.regime).toBe('TRANSITION');
    const strict = detectOpportunities(snapshot);
    expect(strict.find((candidate) => candidate.setupType === 'TREND_CONTINUATION')?.lifecycleState)
      .not.toBe('ARMED');
    expect(strict.find((candidate) => candidate.setupType === 'TREND_PULLBACK')).toMatchObject({
      lifecycleState: 'WATCHING',
      recommendedRiskMultiplier: 0,
      decisionReason: 'WAITING_FOR_CONFIRMATION',
    });

    const supported = detectOpportunities(snapshot, {
      resolveChromaAdvice: () => ({
        adviceId: 'cached-advice',
        candidateId: 'prior-candidate',
        snapshotId: 'prior-snapshot',
        decision: 'NEUTRAL',
        confidence: 0.85,
        effectiveSampleSize: 25,
        estimatedSuccessProbability: 0.7,
        estimatedStopOutProbability: 0.2,
        expectedNetR: 0.3,
        sizeMultiplier: 1,
        scoreAdjustment: 5,
        retrievedMemoryIds: Object.freeze(['memory-1']),
        chromaSnapshotId: 'chroma-snapshot',
        retrievalPolicyVersion: 'policy-1',
        calibrationVersion: 'calibration-1',
        createdAt: base.calculatedAt,
        expiresAt: new Date(new Date(base.calculatedAt).getTime() + 60_000).toISOString(),
      }),
    }).find((candidate) => candidate.setupType === 'TREND_PULLBACK');
    expect(supported).toMatchObject({
      lifecycleState: 'WATCHING',
      recommendedRiskMultiplier: 0.5,
      decisionReason: 'CHROMA_SUPPORTED_TRANSITION',
      chromaAdviceId: 'cached-advice',
    });
  });

  test('ranking is score ordered and cannot make blocked candidates eligible', () => {
    const candidates = scanMarket(input()).candidates;
    const blocked = Object.freeze({
      ...candidates[0],
      candidateId: 'blocked',
      deterministicScore: 1,
      hardBlockReasons: Object.freeze(['RISK_VETO']),
    });
    const ranked = rankCandidates([...candidates, blocked]);
    expect(ranked[0].finalScore).toBeGreaterThanOrEqual(ranked.at(-1)!.finalScore);
    expect(ranked.find((entry) => entry.candidate.candidateId === 'blocked')?.status).toBe('REJECT');
  });

  test('advisory locks prevent duplicate setup reservation until expiration', () => {
    const candidate = scanMarket(input()).candidates.find((entry) => entry.hardBlockReasons.length === 0)!;
    const registry = new AdvisoryOpportunityLockRegistry();
    const now = new Date(candidate.detectedAt).getTime();
    expect(registry.tryLock(candidate, now)).toBe(true);
    expect(registry.tryLock(candidate, now)).toBe(false);
    expect(registry.tryLock(candidate, new Date(candidate.expiresAt).getTime())).toBe(false);
  });
});