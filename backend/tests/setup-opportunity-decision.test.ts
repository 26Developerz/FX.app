import { describe, expect, test } from 'bun:test';
import { decideOpportunity } from '../src/services/setup-opportunity-decision';

describe('setup-specific opportunity decisions', () => {
  test('keeps countertrend continuation blocked regardless of positive history', () => {
    expect(decideOpportunity({
      setupType: 'TREND_CONTINUATION',
      side: 'BUY',
      trendScore: -70,
      deterministicScore: 90,
      chromaAction: 'ALLOW',
      chromaConfidence: 0.95,
      chromaExpectedNetR: 1,
      chromaEffectiveSamples: 50,
      hardSafetyPassed: true,
    })).toEqual({
      allowed: false,
      watch: false,
      riskMultiplier: 0,
      reason: 'CONTINUATION_CONFLICTS_WITH_TREND',
    });
  });

  test('keeps a transitional pullback watching without strong evidence', () => {
    expect(decideOpportunity({
      setupType: 'TREND_PULLBACK',
      side: 'BUY',
      trendScore: 10,
      deterministicScore: 75,
      chromaAction: 'ALLOW',
      chromaConfidence: 0.7,
      chromaExpectedNetR: 0.4,
      chromaEffectiveSamples: 12,
      hardSafetyPassed: true,
    })).toEqual({
      allowed: false,
      watch: true,
      riskMultiplier: 0,
      reason: 'WAITING_FOR_CONFIRMATION',
    });
  });

  test('allows only reduced-risk transition and fade exceptions with strong evidence', () => {
    const evidence = {
      deterministicScore: 75,
      chromaAction: 'ALLOW' as const,
      chromaConfidence: 0.85,
      chromaExpectedNetR: 0.3,
      chromaEffectiveSamples: 25,
      hardSafetyPassed: true,
    };
    expect(decideOpportunity({
      ...evidence,
      setupType: 'TREND_PULLBACK',
      side: 'BUY',
      trendScore: 5,
    }).riskMultiplier).toBe(0.5);
    expect(decideOpportunity({
      ...evidence,
      setupType: 'FAILED_BREAKOUT_FADE',
      side: 'SELL',
      trendScore: 70,
    })).toEqual({
      allowed: true,
      watch: false,
      riskMultiplier: 0.25,
      reason: 'HISTORICALLY_SUPPORTED_REVERSAL',
    });
  });

  test('preserves every hard safety and Chroma veto', () => {
    const base = {
      setupType: 'TREND_PULLBACK' as const,
      side: 'BUY' as const,
      trendScore: 50,
      deterministicScore: 90,
      chromaConfidence: 1,
      chromaExpectedNetR: 1,
      chromaEffectiveSamples: 100,
    };
    expect(decideOpportunity({ ...base, chromaAction: 'ALLOW', hardSafetyPassed: false }).reason)
      .toBe('HARD_SAFETY_FAILURE');
    expect(decideOpportunity({ ...base, chromaAction: 'VETO', hardSafetyPassed: true }).reason)
      .toBe('STRONG_NEGATIVE_HISTORY');
  });
});