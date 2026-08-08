export interface TrailingPositionContext {
  parentId: number;
  stopOrderId: number;
  pair: string;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  baseAtr: number;
  currentTrailingCushionPips: number;
  highestProfitMilestonePips: number;
  quantity: number;
}

export interface AdvisoryAssessment {
  shouldUpdate: boolean;
  nextCushionPips: number;
  recommendedAtrFloorPips: number;
  advisoryWarning?: string;
}

let activeVolatilityWarningContext: string | null = null;

export function updateLatestAtrAdvisoryWarning(warning: string | null): void {
  activeVolatilityWarningContext = warning;
}

export function getLatestAtrAdvisoryWarning(): string | null {
  return activeVolatilityWarningContext;
}

function normalizePair(pair: string): string {
  const compactPair = pair.trim().toUpperCase().replace(/[\s/_-]/g, '');
  if (!/^[A-Z]{6}$/.test(compactPair)) throw new Error(`Invalid FX pair: ${pair}`);
  return compactPair;
}

export class DynamicTrailingStopEngine {
  static evaluateDynamicCushion(
    currentProfitPips: number,
    context: TrailingPositionContext,
    currentLiveAtr: number
  ): AdvisoryAssessment {
    const compactPair = normalizePair(context.pair);
    if (!Number.isFinite(currentProfitPips)) {
      throw new Error('Current profit pips must be finite');
    }
    if (!Number.isFinite(context.baseAtr) || context.baseAtr <= 0) {
      throw new Error('Base ATR must be positive');
    }
    if (!Number.isFinite(currentLiveAtr) || currentLiveAtr <= 0) {
      throw new Error('Current live ATR must be positive');
    }
    if (
      !Number.isFinite(context.currentTrailingCushionPips) ||
      context.currentTrailingCushionPips <= 0
    ) {
      throw new Error('Current trailing cushion pips must be positive');
    }

    const pipSize = compactPair.endsWith('JPY') ? 0.01 : 0.0001;
    const baseAtrPips = context.baseAtr / pipSize;
    const recommendedAtrFloorPips = Math.ceil((currentLiveAtr / pipSize) * 1.65);

    if (currentProfitPips > context.highestProfitMilestonePips) {
      const targetMultiplier = currentProfitPips >= baseAtrPips * 2
        ? 1.25
        : currentProfitPips >= baseAtrPips
          ? 1.65
          : null;
      if (targetMultiplier !== null) {
        const tightenedCushion = Math.ceil(baseAtrPips * targetMultiplier);
        if (tightenedCushion < context.currentTrailingCushionPips) {
          updateLatestAtrAdvisoryWarning(null);
          return {
            shouldUpdate: true,
            nextCushionPips: tightenedCushion,
            recommendedAtrFloorPips,
          };
        }
      }
    }

    if (recommendedAtrFloorPips > context.currentTrailingCushionPips) {
      const advisoryWarning =
        `VOLATILITY_SHOCK_DETECTED: Market volatility recommends widening stop to ` +
        `${recommendedAtrFloorPips} pips. Order modification rejected via anti-loosening safeguards.`;
      updateLatestAtrAdvisoryWarning(advisoryWarning);
      return {
        shouldUpdate: false,
        nextCushionPips: context.currentTrailingCushionPips,
        recommendedAtrFloorPips,
        advisoryWarning,
      };
    }

    updateLatestAtrAdvisoryWarning(null);
    return {
      shouldUpdate: false,
      nextCushionPips: context.currentTrailingCushionPips,
      recommendedAtrFloorPips,
    };
  }

  static calculateTightenedStopPips(
    pair: string,
    currentProfitPips: number,
    currentTrailingPips: number
  ): number {
    normalizePair(pair);
    if (!Number.isFinite(currentProfitPips)) {
      throw new Error('Current profit pips must be finite');
    }
    if (!Number.isFinite(currentTrailingPips) || currentTrailingPips <= 0) {
      throw new Error('Current trailing pips must be positive');
    }

    let milestoneDistance = currentTrailingPips;
    if (currentProfitPips >= 25) milestoneDistance = 4;
    else if (currentProfitPips >= 15) milestoneDistance = 6;
    else if (currentProfitPips >= 8) milestoneDistance = 8;

    return Math.min(currentTrailingPips, milestoneDistance);
  }
}