import type { ChromaOpportunityAdvice } from './adaptive-chroma-adviser.js';
import type { SetupType } from './multi-opportunity-scanner.js';

export type ChromaAction = 'ALLOW' | 'REDUCE' | 'VETO';

export interface CandidateDecisionInput {
  setupType: SetupType;
  side: 'BUY' | 'SELL';
  trendScore: number;
  deterministicScore: number;
  chromaAction: ChromaAction;
  chromaConfidence: number;
  chromaExpectedNetR: number;
  chromaEffectiveSamples: number;
  hardSafetyPassed: boolean;
}

export interface CandidateDecision {
  allowed: boolean;
  watch: boolean;
  riskMultiplier: number;
  reason: string;
}

export function mapChromaAction(
  advice: ChromaOpportunityAdvice | null
): ChromaAction {
  if (advice?.decision === 'VETO') return 'VETO';
  if (advice?.decision === 'REDUCE_SIZE') return 'REDUCE';
  return 'ALLOW';
}

export function decideOpportunity(input: CandidateDecisionInput): CandidateDecision {
  if (!input.hardSafetyPassed) {
    return { allowed: false, watch: false, riskMultiplier: 0, reason: 'HARD_SAFETY_FAILURE' };
  }
  if (input.chromaAction === 'VETO') {
    return { allowed: false, watch: false, riskMultiplier: 0, reason: 'STRONG_NEGATIVE_HISTORY' };
  }

  const directionalTrend = input.side === 'BUY' ? input.trendScore : -input.trendScore;
  const isContinuation = input.setupType === 'TREND_CONTINUATION';
  const isFirstRelaxation = input.setupType === 'TREND_PULLBACK' ||
    input.setupType === 'FAILED_BREAKOUT_FADE';
  const strongChromaEvidence = input.chromaConfidence >= 0.8 &&
    input.chromaEffectiveSamples >= 20 && input.chromaExpectedNetR > 0;

  if (isContinuation && directionalTrend <= -40) {
    return {
      allowed: false,
      watch: false,
      riskMultiplier: 0,
      reason: 'CONTINUATION_CONFLICTS_WITH_TREND',
    };
  }
  if (directionalTrend >= 40) {
    return {
      allowed: true,
      watch: false,
      riskMultiplier: input.chromaAction === 'REDUCE' ? 0.5 : 1,
      reason: 'TREND_ALIGNED',
    };
  }
  if (directionalTrend > -40) {
    if (isFirstRelaxation && strongChromaEvidence) {
      return {
        allowed: true,
        watch: false,
        riskMultiplier: input.chromaAction === 'REDUCE' ? 0.35 : 0.5,
        reason: 'CHROMA_SUPPORTED_TRANSITION',
      };
    }
    return { allowed: false, watch: true, riskMultiplier: 0, reason: 'WAITING_FOR_CONFIRMATION' };
  }
  if (isFirstRelaxation && strongChromaEvidence) {
    return {
      allowed: true,
      watch: false,
      riskMultiplier: 0.25,
      reason: 'HISTORICALLY_SUPPORTED_REVERSAL',
    };
  }
  return { allowed: false, watch: false, riskMultiplier: 0, reason: 'STRONG_TREND_CONFLICT' };
}