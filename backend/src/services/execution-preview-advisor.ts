import type { StrategyAdvisorDecision } from './high-activity-strategy-advisor.js';
import type { MarketStructureAnalysis } from './institutional-market-structure.js';

export type PreviewAction = 'BUY' | 'SELL';
export type ExecutionPreviewStatus =
  | 'READY_FOR_LIVE_REVIEW'
  | 'SLIPPAGE_BLOCKED'
  | 'ADVISOR_BLOCKED'
  | 'DIRECTION_BLOCKED'
  | 'STRUCTURE_BLOCKED'
  | 'STRUCTURE_DIRECTION_BLOCKED'
  | 'RISK_BLOCKED'
  | 'ODD_LOT_BLOCKED';

export interface LiveOrderLeg {
  role: 'ENTRY' | 'TAKE_PROFIT' | 'TRAILING_STOP';
  action: PreviewAction;
  orderType: 'MKT' | 'LMT' | 'TRAIL';
  quantity: number;
  limitPrice: number | null;
  trailAmount: number | null;
  transmit: false;
}

export interface ExecutionPreview {
  status: ExecutionPreviewStatus;
  pair: string;
  action: PreviewAction;
  liveMarketPrice: number;
  spreadPips: number;
  adverseSlippagePips: number;
  atrPips: number;
  stopDistancePips: number;
  spreadCostR: number;
  liveRiskUsd: number;
  liveQuantity: number;
  patternDocumentId: string | null;
  structure: MarketStructureAnalysis;
  legs: LiveOrderLeg[];
}

function finitePositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive`);
}

function emptyPreview(
  status: ExecutionPreviewStatus,
  input: ExecutionPreviewInput,
  market: {
    pair: string;
    liveMarketPrice: number;
    spreadPips: number;
    adverseSlippagePips: number;
    atrPips: number;
  }
): ExecutionPreview {
  return {
    status,
    pair: market.pair,
    action: input.action,
    liveMarketPrice: market.liveMarketPrice,
    spreadPips: market.spreadPips,
    adverseSlippagePips: market.adverseSlippagePips,
    atrPips: market.atrPips,
    stopDistancePips: 0,
    spreadCostR: 0,
    liveRiskUsd: 0,
    liveQuantity: 0,
    patternDocumentId: input.advisorDecision.patternDocumentId,
    structure: input.structure,
    legs: [],
  };
}

export interface ExecutionPreviewInput {
  pair: string;
  action: PreviewAction;
  targetEntryPrice: number;
  atrValue: number;
  liveBid: number;
  liveAsk: number;
  liveEquityUsd: number;
  liveRiskMultiplier: number;
  portfolioExposureMultiplier: number;
  pipValuePerStandardLotUsd: number;
  advisorDecision: StrategyAdvisorDecision;
  structure: MarketStructureAnalysis;
}

function isStructureDirectionAligned(
  action: PreviewAction,
  structure: MarketStructureAnalysis
): boolean {
  if (
    structure.regime === 'INSUFFICIENT_DEPTH' ||
    structure.regime === 'STRUCTURE:NORMAL_REGIME'
  ) return true;
  if (structure.actionBias === 'HARVEST_OR_SHORT') return action === 'SELL';
  if (
    structure.actionBias === 'HARVEST_OR_LONG' ||
    structure.actionBias === 'ACCELERATE_TREND_ENTRY'
  ) return action === 'BUY';
  return false;
}

export function calculateAdverseSlippagePips(input: {
  pair: string;
  action: PreviewAction;
  targetEntryPrice: number;
  liveBid: number;
  liveAsk: number;
}): number {
  const compactPair = input.pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!/^[A-Z]{6}$/.test(compactPair)) throw new Error(`Invalid FX pair: ${input.pair}`);
  finitePositive(input.targetEntryPrice, 'Target entry price');
  finitePositive(input.liveBid, 'Live bid');
  finitePositive(input.liveAsk, 'Live ask');
  if (input.liveAsk < input.liveBid) throw new Error('Live ask must not be below bid');
  const pipSize = compactPair.endsWith('JPY') ? 0.01 : 0.0001;
  const liveMarketPrice = input.action === 'BUY' ? input.liveAsk : input.liveBid;
  const adverseMove = input.action === 'BUY'
    ? liveMarketPrice - input.targetEntryPrice
    : input.targetEntryPrice - liveMarketPrice;
  return Math.max(0, adverseMove / pipSize);
}

export function createExecutionPreview(input: ExecutionPreviewInput): ExecutionPreview {
  const compactPair = input.pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!/^[A-Z]{6}$/.test(compactPair)) throw new Error(`Invalid FX pair: ${input.pair}`);
  finitePositive(input.targetEntryPrice, 'Target entry price');
  finitePositive(input.atrValue, 'ATR value');
  finitePositive(input.liveBid, 'Live bid');
  finitePositive(input.liveAsk, 'Live ask');
  finitePositive(input.liveEquityUsd, 'Live equity');
  if (!Number.isFinite(input.liveRiskMultiplier) || input.liveRiskMultiplier < 0 || input.liveRiskMultiplier > 1) {
    throw new Error('Live risk multiplier must be between zero and one');
  }
  if (
    !Number.isFinite(input.portfolioExposureMultiplier) ||
    input.portfolioExposureMultiplier < 0 ||
    input.portfolioExposureMultiplier > 1
  ) {
    throw new Error('Portfolio exposure multiplier must be between zero and one');
  }
  finitePositive(input.pipValuePerStandardLotUsd, 'USD pip value per standard lot');
  if (input.liveAsk < input.liveBid) throw new Error('Live ask must not be below bid');

  const pair = `${compactPair.slice(0, 3)}/${compactPair.slice(3)}`;
  const pipSize = compactPair.endsWith('JPY') ? 0.01 : 0.0001;
  const liveMarketPrice = input.action === 'BUY' ? input.liveAsk : input.liveBid;
  const market = {
    pair,
    liveMarketPrice,
    spreadPips: (input.liveAsk - input.liveBid) / pipSize,
    adverseSlippagePips: calculateAdverseSlippagePips(input),
    atrPips: input.atrValue / pipSize,
  };

  if (market.adverseSlippagePips > 0.5) {
    return emptyPreview('SLIPPAGE_BLOCKED', input, market);
  }
  if (!['APPROVED', 'APPROVED_WITHOUT_HISTORY'].includes(input.advisorDecision.status)) {
    return emptyPreview('ADVISOR_BLOCKED', input, market);
  }
  const expectedDirection = input.action === 'BUY' ? 'LONG_ONLY' : 'SHORT_ONLY';
  if (input.advisorDecision.direction !== expectedDirection) {
    return emptyPreview('DIRECTION_BLOCKED', input, market);
  }
  if (
    input.structure.regime === 'INVALID_OHLC_DATA' ||
    input.structure.actionBias === 'ABORT_AND_PROTECT' ||
    input.structure.sizeScale === 0
  ) {
    return emptyPreview('STRUCTURE_BLOCKED', input, market);
  }
  if (!isStructureDirectionAligned(input.action, input.structure)) {
    return emptyPreview('STRUCTURE_DIRECTION_BLOCKED', input, market);
  }
  if (input.liveRiskMultiplier === 0 || input.portfolioExposureMultiplier === 0) {
    return emptyPreview('RISK_BLOCKED', input, market);
  }

  const stopDistancePips = Math.max(
    market.atrPips,
    compactPair.endsWith('JPY') ? 8 : 6
  ) * input.structure.stopScale;
  const spreadCostR = market.spreadPips / stopDistancePips;
  const liveRiskUsd = input.liveEquityUsd * 0.02 *
    input.liveRiskMultiplier * input.portfolioExposureMultiplier;
  const lots = liveRiskUsd / (stopDistancePips * input.pipValuePerStandardLotUsd);
  const liveQuantity = Math.floor(lots * 100_000 * input.structure.sizeScale);
  if (liveQuantity < 1_000) {
    return {
      ...emptyPreview('ODD_LOT_BLOCKED', input, market),
      stopDistancePips,
      spreadCostR,
      liveRiskUsd,
    };
  }

  const pricePrecision = compactPair.endsWith('JPY') ? 3 : 5;
  const takeProfitPrice = input.action === 'BUY'
    ? liveMarketPrice + (stopDistancePips * 2 * input.structure.takeProfitScale * pipSize)
    : liveMarketPrice - (stopDistancePips * 2 * input.structure.takeProfitScale * pipSize);
  const closeAction: PreviewAction = input.action === 'BUY' ? 'SELL' : 'BUY';
  return {
    status: 'READY_FOR_LIVE_REVIEW',
    pair,
    action: input.action,
    liveMarketPrice,
    spreadPips: market.spreadPips,
    adverseSlippagePips: market.adverseSlippagePips,
    atrPips: market.atrPips,
    stopDistancePips,
    spreadCostR,
    liveRiskUsd,
    liveQuantity,
    patternDocumentId: input.advisorDecision.patternDocumentId,
    structure: input.structure,
    legs: [
      {
        role: 'ENTRY',
        action: input.action,
        orderType: 'MKT',
        quantity: liveQuantity,
        limitPrice: null,
        trailAmount: null,
        transmit: false,
      },
      {
        role: 'TAKE_PROFIT',
        action: closeAction,
        orderType: 'LMT',
        quantity: liveQuantity,
        limitPrice: Number(takeProfitPrice.toFixed(pricePrecision)),
        trailAmount: null,
        transmit: false,
      },
      {
        role: 'TRAILING_STOP',
        action: closeAction,
        orderType: 'TRAIL',
        quantity: liveQuantity,
        limitPrice: null,
        trailAmount: Number((stopDistancePips * pipSize).toFixed(pricePrecision)),
        transmit: false,
      },
    ],
  };
}