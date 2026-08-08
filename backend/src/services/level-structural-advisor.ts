import { randomUUID } from 'node:crypto';
import dashboard from './dashboard.js';

export interface OpenTradeContext {
  parentId: number;
  takeProfitOrderId: number;
  pair: string;
  direction: 'LONG' | 'SHORT';
  quantity: number;
  entryPrice: number;
}

export interface StructuralWall {
  resistance: number;
  support: number;
  atr: number;
}

export interface LevelRecommendationAlert {
  alertId: string;
  pair: string;
  positionId: number;
  regimeState:
    | 'APPROACHING_RESISTANCE_CEILING'
    | 'APPROACHING_SUPPORT_FLOOR';
  advisoryAction: 'RECOMMEND_TAKE_PROFIT';
  currentPrice: number;
  targetLevel: number;
  distancePips: number;
  timestamp: string;
}

export const passiveTrackedPositions: Record<number, OpenTradeContext> = {};
export const dynamicStructuralWalls: Record<string, StructuralWall> = {};

function normalizePair(pair: string): string {
  const compact = pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!/^[A-Z]{6}$/.test(compact)) throw new Error(`Invalid FX pair: ${pair}`);
  return `${compact.slice(0, 3)}/${compact.slice(3)}`;
}

function requirePositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be positive`);
  }
}

export function trackPassivePosition(position: OpenTradeContext): void {
  const pair = normalizePair(position.pair);
  if (!Number.isInteger(position.parentId) || position.parentId <= 0) {
    throw new Error('Parent ID must be a positive integer');
  }
  if (!Number.isInteger(position.takeProfitOrderId) || position.takeProfitOrderId <= 0) {
    throw new Error('Take-profit order ID must be a positive integer');
  }
  requirePositive(position.quantity, 'Position quantity');
  requirePositive(position.entryPrice, 'Entry price');
  passiveTrackedPositions[position.parentId] = { ...position, pair };
}

export function updateStructuralWall(pairInput: string, wall: StructuralWall): void {
  const pair = normalizePair(pairInput);
  requirePositive(wall.resistance, 'Resistance');
  requirePositive(wall.support, 'Support');
  requirePositive(wall.atr, 'ATR');
  if (wall.resistance <= wall.support) {
    throw new Error('Resistance must be above support');
  }
  dynamicStructuralWalls[pair] = { ...wall };
}

export class LevelStructuralAdvisor {
  static evaluatePositionLevels(
    pairInput: string,
    currentMarketPrice: number
  ): LevelRecommendationAlert[] {
    const pair = normalizePair(pairInput);
    requirePositive(currentMarketPrice, 'Current market price');
    const levels = dynamicStructuralWalls[pair];
    if (!levels) return [];

    const recommendations: LevelRecommendationAlert[] = [];
    const buffer = levels.atr * 0.15;
    const pipSize = pair.endsWith('/JPY') ? 0.01 : 0.0001;

    for (const position of Object.values(passiveTrackedPositions)) {
      if (position.pair !== pair) continue;
      const targetLevel = position.direction === 'LONG'
        ? levels.resistance
        : levels.support;
      const rawDistance = position.direction === 'LONG'
        ? targetLevel - currentMarketPrice
        : currentMarketPrice - targetLevel;
      if (rawDistance > buffer) continue;

      recommendations.push({
        alertId: `adv_${pair.replace('/', '')}_${randomUUID()}`,
        pair,
        positionId: position.parentId,
        regimeState: position.direction === 'LONG'
          ? 'APPROACHING_RESISTANCE_CEILING'
          : 'APPROACHING_SUPPORT_FLOOR',
        advisoryAction: 'RECOMMEND_TAKE_PROFIT',
        currentPrice: currentMarketPrice,
        targetLevel,
        distancePips: Number((Math.max(rawDistance, 0) / pipSize).toFixed(1)),
        timestamp: new Date().toISOString(),
      });
    }

    return recommendations;
  }
}

export function trackTickRecommendations(
  pair: string,
  currentMarketPrice: number
): LevelRecommendationAlert[] {
  const recommendations = LevelStructuralAdvisor.evaluatePositionLevels(
    pair,
    currentMarketPrice
  );
  for (const alert of recommendations) {
    dashboard.logExecution(
      `[Structural Recommendation] ${alert.pair} (ID: ${alert.positionId}) - ` +
      `State: ${alert.regimeState}. Action: ${alert.advisoryAction}. ` +
      `Current: ${alert.currentPrice} | Level: ${alert.targetLevel} ` +
      `(Gap: ${alert.distancePips} pips).`,
      'INFO'
    );
  }
  return recommendations;
}