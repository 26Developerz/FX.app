export type ExitPolicyAction = 'KEEP' | 'TIGHTEN' | 'TAKE_PROFIT' | 'CLOSE';

export interface ExitPolicyInput {
  pair: string;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  initialStopPrice: number;
  currentStopPrice: number;
  takeProfitPrice: number;
  currentPrice: number;
  currentAtr: number;
  supportPrice: number | null;
  resistancePrice: number | null;
  exhaustionScore: number;
}

export interface ExitPolicyDecision {
  action: ExitPolicyAction;
  reason: string;
  currentR: number;
  nextStopPrice: number | null;
}

function finitePositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be finite and positive`);
}

export function decideUnifiedExit(input: ExitPolicyInput): ExitPolicyDecision {
  finitePositive(input.entryPrice, 'Entry price');
  finitePositive(input.initialStopPrice, 'Initial stop price');
  finitePositive(input.currentStopPrice, 'Current stop price');
  finitePositive(input.takeProfitPrice, 'Take-profit price');
  finitePositive(input.currentPrice, 'Current price');
  finitePositive(input.currentAtr, 'Current ATR');
  if (!Number.isFinite(input.exhaustionScore) || input.exhaustionScore < 0 || input.exhaustionScore > 1) {
    throw new Error('Exhaustion score must be between zero and one');
  }
  const direction = input.side === 'BUY' ? 1 : -1;
  const initialRisk = direction * (input.entryPrice - input.initialStopPrice);
  if (initialRisk <= 0) throw new Error('Initial stop must be protective for the position side');
  const currentR = direction * (input.currentPrice - input.entryPrice) / initialRisk;
  const targetReached = input.side === 'BUY'
    ? input.currentPrice >= input.takeProfitPrice
    : input.currentPrice <= input.takeProfitPrice;
  if (targetReached) {
    return Object.freeze({ action: 'TAKE_PROFIT', reason: 'TARGET_REACHED', currentR, nextStopPrice: null });
  }
  const structureInvalidated = input.side === 'BUY'
    ? input.supportPrice !== null && input.currentPrice < input.supportPrice
    : input.resistancePrice !== null && input.currentPrice > input.resistancePrice;
  if (structureInvalidated) {
    return Object.freeze({ action: 'CLOSE', reason: 'STRUCTURE_INVALIDATED', currentR, nextStopPrice: null });
  }
  if (currentR >= 1.5 && input.exhaustionScore >= 0.8) {
    return Object.freeze({ action: 'TAKE_PROFIT', reason: 'PROFIT_EXHAUSTION', currentR, nextStopPrice: null });
  }
  if (currentR >= 0.75) {
    const breakEvenBuffer = input.currentAtr * 0.1;
    const atrTrail = input.currentAtr * 1.25;
    const candidateStop = input.side === 'BUY'
      ? Math.max(input.entryPrice + breakEvenBuffer, input.currentPrice - atrTrail)
      : Math.min(input.entryPrice - breakEvenBuffer, input.currentPrice + atrTrail);
    const tightens = input.side === 'BUY'
      ? candidateStop > input.currentStopPrice && candidateStop < input.currentPrice
      : candidateStop < input.currentStopPrice && candidateStop > input.currentPrice;
    if (tightens) {
      return Object.freeze({ action: 'TIGHTEN', reason: 'R_ATR_PROTECTION', currentR, nextStopPrice: candidateStop });
    }
  }
  return Object.freeze({ action: 'KEEP', reason: 'POSITION_VALID', currentR, nextStopPrice: null });
}