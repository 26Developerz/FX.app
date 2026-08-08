import { describe, expect, test } from 'bun:test';
import {
  ChromaAdviceCache,
  aggregateChromaEvidence,
  type ChromaEvidenceRecord,
} from '../src/services/adaptive-chroma-adviser';
import type { AdaptiveVetoPolicy } from '../src/services/adaptive-policy-engine';

const policy: AdaptiveVetoPolicy = {
  minimumSimilarity: 0.75,
  minimumEffectiveSamples: 20,
  reduceSizeStopOutProbability: 0.5,
  vetoStopOutProbability: 0.66,
  reduceSizeConfidence: 0.6,
  vetoConfidence: 0.8,
  minimumExpectedNetR: 0,
  maximumFalseVetoRate: 0.2,
  recentEvidenceWeight: 0.6,
  lifetimeEvidenceWeight: 0.4,
};

function evidence(index: number, overrides: Partial<ChromaEvidenceRecord> = {}): ChromaEvidenceRecord {
  return {
    memoryId: `memory-${index}`,
    candidateId: `candidate-${index}`,
    similarity: 0.95,
    setupType: 'BREAKOUT_PULLBACK',
    pair: 'EUR/USD',
    side: 'BUY',
    featureVersion: 'features-1',
    strategyVersion: 'strategy-1',
    trendScoreBand: 'WEAK_BULLISH',
    hourlyTrendDirection: 'BULLISH',
    structureRegime: 'STRUCTURE:BREAKOUT_PULLBACK_VALIDATED',
    volatilityRegime: 'EXPANSION',
    session: 'LONDON',
    outcomeKnownAt: '2026-08-01T00:00:00Z',
    stopOut: true,
    netReturnR: -1,
    actualOutcome: true,
    dataQuality: 1,
    executionReliability: 1,
    ...overrides,
  };
}

function advice(records: ChromaEvidenceRecord[]) {
  return aggregateChromaEvidence({
    candidateId: 'current-candidate',
    snapshotId: 'current-snapshot',
    setupType: 'BREAKOUT_PULLBACK',
    pair: 'EUR/USD',
    side: 'BUY',
    featureVersion: 'features-1',
    strategyVersion: 'strategy-1',
    trendScoreBand: 'WEAK_BULLISH',
    hourlyTrendDirection: 'BULLISH',
    structureRegime: 'STRUCTURE:BREAKOUT_PULLBACK_VALIDATED',
    volatilityRegime: 'EXPANSION',
    session: 'LONDON',
    evidence: records,
    policy,
    now: new Date('2026-08-06T00:00:00Z'),
  });
}

describe('adaptive Chroma adviser', () => {
  test('treats sparse or duplicated evidence as insufficient', () => {
    const records = Array.from({ length: 30 }, (_, index) => evidence(index, {
      candidateId: index < 29 ? 'duplicate-candidate' : `candidate-${index}`,
    }));
    const result = advice(records);
    expect(result.decision).toBe('INSUFFICIENT_EVIDENCE');
    expect(result.effectiveSampleSize).toBeLessThan(3);
    expect(result.sizeMultiplier).toBe(1);
  });

  test('vetoes only strong independent negative evidence and never recommends risk increase', () => {
    const result = advice(Array.from({ length: 30 }, (_, index) => evidence(index)));
    expect(result.decision).toBe('VETO');
    expect(result.confidence).toBeGreaterThanOrEqual(policy.vetoConfidence);
    expect(result.sizeMultiplier).toBe(0);
    expect(result.scoreAdjustment).toBe(-15);
  });

  test('keeps positive evidence bounded to ranking advice', () => {
    const result = advice(Array.from({ length: 30 }, (_, index) => evidence(index, {
      stopOut: false,
      netReturnR: 1.5,
    })));
    expect(result.decision).toBe('NEUTRAL');
    expect(result.sizeMultiplier).toBe(1);
    expect(result.scoreAdjustment).toBeGreaterThan(0);
    expect(result.scoreAdjustment).toBeLessThanOrEqual(5);
  });

  test('expires cached advice instead of serving stale evidence', () => {
    const result = advice(Array.from({ length: 30 }, (_, index) => evidence(index)));
    const cache = new ChromaAdviceCache();
    cache.set(result);
    expect(cache.get(result.candidateId, new Date(result.createdAt))).toEqual(result);
    expect(cache.get(result.candidateId, new Date(result.expiresAt))).toBeNull();
  });
});