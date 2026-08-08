import {
  evaluateVetoCounterfactualBars,
  type CounterfactualBar,
} from './counterfactual-reconciliation-engine.js';
import type { OpportunityCandidate } from './multi-opportunity-scanner.js';

export const SCANNER_COUNTERFACTUAL_MODEL_VERSION = 'scanner-counterfactual-1.0.0';
export const SCANNER_OUTCOME_LABEL_VERSION = 'scanner-barrier-label-1.0.0';

export interface ScannerCounterfactualOutcome {
  candidateId: string;
  outcomeType: 'COUNTERFACTUAL';
  label: 'TARGET_BEFORE_STOP' | 'STOP_BEFORE_TARGET';
  netReturnR: number;
  maximumFavorableExcursionR: number;
  maximumAdverseExcursionR: number;
  holdingMinutes: number;
  targetBeforeStop: boolean;
  stopBeforeTarget: boolean;
  labelDefinitionVersion: string;
  executionModelVersion: string;
}

export function evaluateScannerCandidateCounterfactual(
  candidate: OpportunityCandidate,
  subsequentBars: readonly CounterfactualBar[]
): ScannerCounterfactualOutcome | null {
  const compactPair = candidate.pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!/^[A-Z]{6}$/.test(compactPair)) throw new Error(`Invalid scanner pair: ${candidate.pair}`);
  const pipSize = compactPair.endsWith('JPY') ? 0.01 : 0.0001;
  const minimumStopPips = compactPair.endsWith('JPY') ? 8 : 6;
  const stopDistancePips = Math.max(candidate.atrPips, minimumStopPips) * candidate.proposedStopScale;
  const targetDistancePips = stopDistancePips * 2 * candidate.proposedTargetScale;
  const direction = candidate.side === 'BUY' ? 1 : -1;
  const entryPrice = candidate.currentEntryPrice;
  const result = evaluateVetoCounterfactualBars({
    adviceId: candidate.candidateId,
    pair: candidate.pair,
    direction: candidate.side,
    entryPrice,
    initialStopLoss: entryPrice - direction * stopDistancePips * pipSize,
    initialTakeProfit: entryPrice + direction * targetDistancePips * pipSize,
    advisedAt: new Date(candidate.detectedAt).getTime(),
    expiresAt: new Date(candidate.detectedAt).getTime() + 24 * 60 * 60_000,
    patternDocumentId: null,
    structuralDocumentId: null,
  }, subsequentBars);
  if (result.resolution !== 'RESOLVED_TARGET' && result.resolution !== 'RESOLVED_STOP') return null;
  const targetBeforeStop = result.resolution === 'RESOLVED_TARGET';
  const grossReturnR = targetBeforeStop ? targetDistancePips / stopDistancePips : -1;
  const spreadCostR = candidate.spreadPips / stopDistancePips;
  return Object.freeze({
    candidateId: candidate.candidateId,
    outcomeType: 'COUNTERFACTUAL',
    label: targetBeforeStop ? 'TARGET_BEFORE_STOP' : 'STOP_BEFORE_TARGET',
    netReturnR: grossReturnR - spreadCostR,
    maximumFavorableExcursionR: result.maximumFavorableExcursionR,
    maximumAdverseExcursionR: result.maximumAdverseExcursionR,
    holdingMinutes: result.evaluatedBarCount * 5,
    targetBeforeStop,
    stopBeforeTarget: !targetBeforeStop,
    labelDefinitionVersion: SCANNER_OUTCOME_LABEL_VERSION,
    executionModelVersion: SCANNER_COUNTERFACTUAL_MODEL_VERSION,
  });
}