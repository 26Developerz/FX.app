import { describe, expect, test } from 'bun:test';
import {
  calculateAdverseSlippagePips,
  createExecutionPreview,
} from '../src/services/execution-preview-advisor';
import type { StrategyAdvisorDecision } from '../src/services/high-activity-strategy-advisor';
import { parseLockedCandidateRisk } from '../src/services/scanner-ledger';

const approvedDecision: StrategyAdvisorDecision = {
  status: 'APPROVED',
  pair: 'EUR/USD',
  direction: 'LONG_ONLY',
  regime: 'BULLISH_CONTINUATION',
  signature: 'shape',
  patternDocumentId: 'pattern-1',
  matchesCount: 5,
  trainedSampleSize: 5,
  historicalStopOutRate: 0.2,
  historicalWinRate: 0.8,
  historicalAveragePips: 12,
};

const normalStructure = {
  regime: 'STRUCTURE:NORMAL_REGIME' as const,
  actionBias: 'NEUTRAL' as const,
  sizeScale: 1,
  takeProfitScale: 1,
  stopScale: 1,
  resistance: 1.2,
  support: 1,
  averageRange: 0.001,
};

const baseInput = {
  pair: 'EUR/USD',
  action: 'BUY' as const,
  targetEntryPrice: 1.1,
  atrValue: 0.0005,
  liveBid: 1.09998,
  liveAsk: 1.10002,
  liveEquityUsd: 100_000,
  liveRiskMultiplier: 1,
  portfolioExposureMultiplier: 1,
  pipValuePerStandardLotUsd: 10,
  advisorDecision: approvedDecision,
  structure: normalStructure,
};

describe('createExecutionPreview', () => {
  test('accepts only bounded server-owned locked candidate risk', () => {
    expect(parseLockedCandidateRisk(
      'candidate-1',
      'EUR/USD',
      'BUY',
      { recommendedRiskMultiplier: 0.25, hardBlockReasons: [], setupActivation: 'REDUCED_RISK' }
    ).recommendedRiskMultiplier).toBe(0.25);
    expect(() => parseLockedCandidateRisk(
      'candidate-1',
      'EUR/USD',
      'BUY',
      { recommendedRiskMultiplier: 1.01, hardBlockReasons: [], setupActivation: 'ACTIVE' }
    )).toThrow('risk payload is invalid');
    expect(() => parseLockedCandidateRisk(
      'candidate-1',
      'EUR/USD',
      'BUY',
      { recommendedRiskMultiplier: 1, hardBlockReasons: [], setupActivation: 'OBSERVE_ONLY' }
    )).toThrow('risk payload is invalid');
  });

  test('blocks directionally adverse slippage above half a pip', () => {
    const preview = createExecutionPreview({ ...baseInput, liveAsk: 1.10006 });
    expect(preview.status).toBe('SLIPPAGE_BLOCKED');
    expect(preview.legs).toEqual([]);
  });

  test('does not treat favorable movement as adverse slippage', () => {
    expect(calculateAdverseSlippagePips({
      pair: 'EUR/USD',
      action: 'BUY',
      targetEntryPrice: 1.1,
      liveBid: 1.0998,
      liveAsk: 1.0999,
    })).toBe(0);
  });

  test('blocks a non-approved Chroma strategy decision', () => {
    const preview = createExecutionPreview({
      ...baseInput,
      advisorDecision: { ...approvedDecision, status: 'BLOCKED_BY_HISTORY' },
    });
    expect(preview.status).toBe('ADVISOR_BLOCKED');
    expect(preview.liveQuantity).toBe(0);
  });

  test('creates only non-transmitting live review bracket legs', () => {
    const preview = createExecutionPreview(baseInput);
    expect(preview.status).toBe('READY_FOR_LIVE_REVIEW');
    expect(preview.liveQuantity).toBe(3_333_333);
    expect(preview.spreadCostR).toBeCloseTo(0.4 / 6);
    expect(preview.legs).toHaveLength(3);
    expect(preview.legs.every((leg) => leg.transmit === false)).toBe(true);
    expect(preview.legs[1].limitPrice).toBe(1.10122);
  });

  test('does not widen structural stops from historical stop rate alone', () => {
    const preview = createExecutionPreview({
      ...baseInput,
      advisorDecision: { ...approvedDecision, historicalStopOutRate: 0.9 },
    });
    expect(preview.stopDistancePips).toBeCloseTo(6);
    expect(preview.liveRiskUsd).toBe(2_000);
  });

  test('applies continuous live risk and blocks zero-risk entries', () => {
    const reduced = createExecutionPreview({ ...baseInput, liveRiskMultiplier: 0.25 });
    expect(reduced.status).toBe('READY_FOR_LIVE_REVIEW');
    expect(reduced.liveRiskUsd).toBe(500);
    expect(reduced.liveQuantity).toBe(833_333);

    const blocked = createExecutionPreview({ ...baseInput, liveRiskMultiplier: 0 });
    expect(blocked.status).toBe('RISK_BLOCKED');
    expect(blocked.liveQuantity).toBe(0);
    expect(blocked.legs).toEqual([]);
  });

  test('allows portfolio exposure to reduce risk but never increase it', () => {
    const reduced = createExecutionPreview({ ...baseInput, portfolioExposureMultiplier: 0.4 });
    expect(reduced.liveRiskUsd).toBe(800);
    expect(reduced.liveQuantity).toBe(1_333_333);
    expect(createExecutionPreview({ ...baseInput, portfolioExposureMultiplier: 0 }).status)
      .toBe('RISK_BLOCKED');
    expect(() => createExecutionPreview({ ...baseInput, portfolioExposureMultiplier: 1.01 }))
      .toThrow('Portfolio exposure multiplier');
  });

  test('requires a converted USD pip value instead of assuming all pairs are USD-quoted', () => {
    expect(() => createExecutionPreview({
      ...baseInput,
      pair: 'EUR/GBP',
      pipValuePerStandardLotUsd: 0,
    })).toThrow('USD pip value');
  });

  test('blocks exhaustion and structure-direction conflicts', () => {
    let brokerDispatchCount = 0;
    const exhaustionPreview = createExecutionPreview({
      ...baseInput,
      structure: {
        ...normalStructure,
        regime: 'STRUCTURE:BREAKOUT_FADEOUT_EXHAUSTION',
        actionBias: 'ABORT_AND_PROTECT',
        sizeScale: 0,
        stopScale: 2,
      },
    });
    if (exhaustionPreview.status === 'READY_FOR_LIVE_REVIEW') {
      exhaustionPreview.legs.forEach(() => {
        brokerDispatchCount += 1;
      });
    }
    expect(exhaustionPreview.status).toBe('STRUCTURE_BLOCKED');
    expect(exhaustionPreview.legs).toEqual([]);
    expect(brokerDispatchCount).toBe(0);
    expect(createExecutionPreview({
      ...baseInput,
      structure: {
        ...normalStructure,
        regime: 'STRUCTURE:RETESTING_RESISTANCE',
        actionBias: 'HARVEST_OR_SHORT',
        sizeScale: 1.3,
      },
    }).status).toBe('STRUCTURE_DIRECTION_BLOCKED');
  });

  test('applies aligned structural scales to live review legs', () => {
    const preview = createExecutionPreview({
      ...baseInput,
      structure: {
        ...normalStructure,
        regime: 'STRUCTURE:BREAKOUT_PULLBACK_VALIDATED',
        actionBias: 'ACCELERATE_TREND_ENTRY',
        sizeScale: 1.5,
        takeProfitScale: 1.8,
      },
    });
    expect(preview.status).toBe('READY_FOR_LIVE_REVIEW');
    expect(preview.liveQuantity).toBe(5_000_000);
    expect(preview.legs[1].limitPrice).toBe(1.10218);
  });
});