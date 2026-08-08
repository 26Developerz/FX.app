import { randomUUID } from 'node:crypto';
import { ChromaMemoryHub } from './chroma-memory-hub.js';
import {
  analyzeInstitutionalMarketStructure,
  type MarketStructureAnalysis,
} from './institutional-market-structure.js';
import type { RawCandle } from './market-pattern-advisor.js';

interface StructuralMemoryStore {
  commitStructuralObservation(input: {
    id: string;
    pair: string;
    regime: string;
    actionBias: string;
    sizeScale: number;
    takeProfitScale: number;
    stopScale: number;
    recentCloses: readonly number[];
    observedAt?: number;
  }): Promise<boolean>;
}

export interface StructuralMemoryProfile extends MarketStructureAnalysis {
  chromaDocumentId: string | null;
}

function normalizePair(pair: string): string {
  const compact = pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!/^[A-Z]{6}$/.test(compact)) throw new Error(`Invalid FX pair: ${pair}`);
  return `${compact.slice(0, 3)}/${compact.slice(3)}`;
}

export class StructuralMemoryAdvisor {
  constructor(private readonly memory: StructuralMemoryStore = new ChromaMemoryHub()) {}

  async analyze(pairInput: string, candles: readonly RawCandle[]): Promise<StructuralMemoryProfile> {
    const pair = normalizePair(pairInput);
    const analysis = analyzeInstitutionalMarketStructure(candles);
    if (
      analysis.regime === 'INSUFFICIENT_DEPTH' ||
      analysis.regime === 'INVALID_OHLC_DATA'
    ) {
      return { ...analysis, chromaDocumentId: null };
    }

    const documentId = `struct_${pair.replace('/', '')}_${randomUUID()}`;
    let persisted = false;
    try {
      persisted = await this.memory.commitStructuralObservation({
        id: documentId,
        pair,
        regime: analysis.regime,
        actionBias: analysis.actionBias,
        sizeScale: analysis.sizeScale,
        takeProfitScale: analysis.takeProfitScale,
        stopScale: analysis.stopScale,
        recentCloses: candles.slice(-5).map((candle) => candle.close),
      });
    } catch {
      persisted = false;
    }
    return {
      ...analysis,
      chromaDocumentId: persisted ? documentId : null,
    };
  }
}