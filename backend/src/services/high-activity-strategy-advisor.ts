import { randomUUID } from 'node:crypto';
import {
  ChromaMemoryHub,
  type PatternMemoryMatch,
  type PatternOutcome,
} from './chroma-memory-hub.js';
import {
  assessHistoricalPattern,
  classifyPatternRegime,
  convertToHeikinAshi,
  createHeikinAshiSignature,
  type HistoricalPatternMatch,
  type RawCandle,
} from './market-pattern-advisor.js';
import {
  TechnicalIndicatorEngine,
  type TrendAlignment,
} from './technical-indicator-engine.js';

interface PatternMemoryStore {
  queryPatternMatches(
    pair: string,
    signature: string,
    regime: string,
    nResults?: number
  ): Promise<PatternMemoryMatch[]>;
  commitPatternObservation(
    id: string,
    pair: string,
    signature: string,
    regime: string,
    observedAt?: number
  ): Promise<void>;
  updatePatternOutcome(id: string, outcome: PatternOutcome): Promise<boolean>;
}

export type StrategyAdvisorStatus =
  | 'INSUFFICIENT_DATA'
  | 'NO_TREND_ALIGNMENT'
  | 'NO_PATTERN_ALIGNMENT'
  | 'BLOCKED_BY_HISTORY'
  | 'APPROVED_WITHOUT_HISTORY'
  | 'APPROVED';

export interface StrategyAdvisorDecision {
  status: StrategyAdvisorStatus;
  pair: string;
  direction: TrendAlignment;
  regime: string | null;
  signature: string | null;
  patternDocumentId: string | null;
  matchesCount: number;
  trainedSampleSize: number;
  historicalStopOutRate: number;
  historicalWinRate: number;
  historicalAveragePips: number;
}

function normalizePair(pair: string): string {
  const compact = pair.trim().toUpperCase().replace(/[\s/_-]/g, '');
  if (!/^[A-Z]{6}$/.test(compact)) throw new Error(`Invalid FX pair: ${pair}`);
  return `${compact.slice(0, 3)}/${compact.slice(3)}`;
}

function isDirectionallyAligned(direction: TrendAlignment, regime: string): boolean {
  return (
    (direction === 'LONG_ONLY' && regime.includes('BULLISH')) ||
    (direction === 'SHORT_ONLY' && regime.includes('BEARISH'))
  );
}

function toHistoricalMatch(match: PatternMemoryMatch): HistoricalPatternMatch {
  return {
    exitReason: String(match.metadata.exitReason || match.metadata.exit_reason || ''),
    isTrained: match.metadata.isTrained === true || match.metadata.is_trained === true,
    grossPips: Number(match.metadata.grossPips ?? match.metadata.gross_pips ?? 0),
    netProfitUsd: Number(
      match.metadata.netProfitUsd ?? match.metadata.net_profit_usd ?? 0
    ),
  };
}

export class HighActivityStrategyAdvisor {
  constructor(
    private readonly memory: PatternMemoryStore = new ChromaMemoryHub(),
    private readonly blockThreshold = 0.66
  ) {}

  async evaluate(input: {
    pair: string;
    oneHourCloses: readonly number[];
    fiveMinuteCloses: readonly number[];
    rawCandles: readonly RawCandle[];
  }): Promise<StrategyAdvisorDecision> {
    const pair = normalizePair(input.pair);
    if (
      input.oneHourCloses.length < 200 ||
      input.fiveMinuteCloses.length < 21 ||
      input.rawCandles.length < 5
    ) {
      return this.emptyDecision('INSUFFICIENT_DATA', pair);
    }

    const direction = TechnicalIndicatorEngine.checkTrendAlignment(
      input.oneHourCloses,
      input.fiveMinuteCloses
    );
    if (direction === 'NO_ALIGNMENT') {
      return this.emptyDecision('NO_TREND_ALIGNMENT', pair);
    }

    const heikinAshi = convertToHeikinAshi(input.rawCandles.slice(-10));
    const signature = createHeikinAshiSignature(heikinAshi);
    const regime = classifyPatternRegime(heikinAshi);
    if (!isDirectionallyAligned(direction, regime)) {
      return {
        ...this.emptyDecision('NO_PATTERN_ALIGNMENT', pair),
        direction,
        regime,
        signature,
      };
    }

    const matches = await this.memory.queryPatternMatches(pair, signature, regime, 20);
    const assessment = assessHistoricalPattern(
      matches.map(toHistoricalMatch),
      this.blockThreshold
    );
    if (assessment.shouldBlock) {
      return {
        status: 'BLOCKED_BY_HISTORY',
        pair,
        direction,
        regime,
        signature,
        patternDocumentId: null,
        matchesCount: assessment.sampleSize,
        trainedSampleSize: assessment.trainedSampleSize,
        historicalStopOutRate: assessment.stopOutRate,
        historicalWinRate: assessment.winRate,
        historicalAveragePips: assessment.averagePips,
      };
    }

    const patternDocumentId = randomUUID();
    await this.memory.commitPatternObservation(
      patternDocumentId,
      pair,
      signature,
      regime
    );
    return {
      status: assessment.trainedSampleSize > 0 ? 'APPROVED' : 'APPROVED_WITHOUT_HISTORY',
      pair,
      direction,
      regime,
      signature,
      patternDocumentId,
      matchesCount: assessment.sampleSize,
      trainedSampleSize: assessment.trainedSampleSize,
      historicalStopOutRate: assessment.stopOutRate,
      historicalWinRate: assessment.winRate,
      historicalAveragePips: assessment.averagePips,
    };
  }

  updateOutcome(documentId: string, outcome: PatternOutcome): Promise<boolean> {
    return this.memory.updatePatternOutcome(documentId, outcome);
  }

  private emptyDecision(
    status: StrategyAdvisorStatus,
    pair: string
  ): StrategyAdvisorDecision {
    return {
      status,
      pair,
      direction: 'NO_ALIGNMENT',
      regime: null,
      signature: null,
      patternDocumentId: null,
      matchesCount: 0,
      trainedSampleSize: 0,
      historicalStopOutRate: 0,
      historicalWinRate: 0,
      historicalAveragePips: 0,
    };
  }
}