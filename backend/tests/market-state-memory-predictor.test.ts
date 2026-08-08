import { describe, expect, test } from 'bun:test';
import {
  aggregateMarketStateEvidence,
  MarketStateMemoryPredictor,
} from '../src/services/market-state-memory-predictor';
import { scanMarket } from '../src/services/multi-opportunity-scanner';
import type { RawCandle } from '../src/services/market-pattern-advisor';

function scannerResult() {
  const fiveMinuteCandles: RawCandle[] = Array.from({ length: 40 }, (_, index) => {
    const open = 1.08 + index * 0.0002;
    return { open, high: open + 0.0003, low: open - 0.0001, close: open + 0.0002 };
  });
  return scanMarket({
    pair: 'EUR/USD',
    oneHourCloses: Array.from({ length: 220 }, (_, index) => 1.04 + index * 0.0002),
    fiveMinuteCandles,
    bid: fiveMinuteCandles.at(-1)!.close,
    ask: fiveMinuteCandles.at(-1)!.close + 0.0001,
    marketEventTime: new Date('2026-08-06T12:00:00Z'),
    receivedAt: new Date('2026-08-06T12:00:00.100Z'),
    calculatedAt: new Date('2026-08-06T12:00:00.200Z'),
  });
}

describe('market-state memory predictor', () => {
  test('returns neutral novelty rather than veto when no history exists', async () => {
    const result = scannerResult();
    const candidate = result.candidates[0];
    const predictor = new MarketStateMemoryPredictor({ queryFxExperiences: async () => [] });
    expect(await predictor.assess(result.snapshot, candidate)).toMatchObject({
      pTarget: 0.5,
      pStop: 0.5,
      confidence: 0,
      regimeNovelty: 1,
      retrievalMode: 'NO_EVIDENCE',
    });
  });

  test('aggregates probabilities and excursion statistics without collapsing family evidence', () => {
    const metadata = {
      netR: 1,
      mfeR: 1.5,
      maeR: -0.25,
      holdingMinutes: 30,
      targetBeforeStop: true,
      stopBeforeTarget: false,
    };
    const result = aggregateMarketStateEvidence({
      candidateId: 'candidate',
      exact: [{ id: 'exact', weight: 1, similarity: 0.9, exact: true, metadata }],
      family: [{ id: 'family', weight: 0.5, similarity: 0.8, exact: false, metadata: { ...metadata, netR: -0.5, targetBeforeStop: false, stopBeforeTarget: true } }],
    });
    expect(result.exactPairSamples).toBe(1);
    expect(result.familySamples).toBe(1);
    expect(result.pTarget).toBeCloseTo(2 / 3);
    expect(result.pStop).toBeCloseTo(1 / 3);
    expect(result.expectedMfeR).toBe(1.5);
    expect(result.dispersion).toBeGreaterThan(0);
  });
});