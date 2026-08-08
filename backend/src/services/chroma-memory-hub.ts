type ChromaSpace = 'cosine' | 'l2';
import type { FxPairFamily } from '../config/broker-symbol-wrapper.js';

type ChromaMetadata = Record<string, boolean | number | string>;

interface ChromaCollection {
  id: string;
}

interface ChromaQueryResult {
  ids?: string[][];
  metadatas?: Array<Array<ChromaMetadata | null>>;
  distances?: number[][];
}

interface ChromaGetResult {
  ids?: string[];
  metadatas?: Array<ChromaMetadata | null>;
}

export interface FxMemoryMetadata extends ChromaMetadata {
  experienceId: string;
  pair: string;
  setupType: string;
  side: 'BUY' | 'SELL';
  trendRegime: string;
  volatilityRegime: string;
  structureRegime: string;
  session: string;
  source: 'BACKTEST' | 'LIVE';
  strategyVersion: string;
  featureVersion: string;
  embeddingVersion: string;
  outcomeKnownAtMs: number;
  netR: number;
  mfeR: number;
  maeR: number;
  holdingMinutes: number;
  targetBeforeStop: boolean;
  stopBeforeTarget: boolean;
  profitable: boolean;
  actualExecution: boolean;
  informationValue: number;
  retrievalCount: number;
  protectedMemory: boolean;
}

export interface FxExperienceRecord {
  id: string;
  document: string;
  embedding: readonly number[];
  metadata: FxMemoryMetadata;
}

export interface PatternMemoryMatch {
  id: string;
  metadata: ChromaMetadata;
}

export interface PatternOutcome {
  exitReason: string;
  netProfitUsd: number;
  grossPips: number;
  source: 'BACKTEST' | 'LIVE';
  executed: boolean;
  actualExecution: boolean;
  liveAuthority?: number;
}

export type AdaptiveMemoryLayer =
  | 'EPISODIC_OPPORTUNITY'
  | 'SETUP_PERFORMANCE'
  | 'POLICY_EXPERIMENT'
  | 'REGIME_TRANSITION'
  | 'OPERATIONAL_INCIDENT'
  | 'LIFETIME_SUMMARY';

export interface AdaptiveMemoryRecord {
  id: string;
  layer: AdaptiveMemoryLayer;
  document: string;
  embedding?: readonly number[];
  metadata: ChromaMetadata;
}

export interface AdaptiveOpportunityMemoryMatch extends PatternMemoryMatch {
  similarity: number;
}

type ChromaWhere = Record<string, unknown>;

const COLLECTIONS = {
  macro: { name: 'fx_macro_event_memory', space: 'cosine' },
  execution: { name: 'ibkr_execution_analytics', space: 'l2' },
  patterns: { name: 'ibkr_order_book_memory', space: 'cosine' },
  structures: { name: 'ibkr_structural_memory', space: 'cosine' },
  episodicOpportunities: { name: 'adaptive_episodic_opportunity_memory', space: 'cosine' },
  setupPerformance: { name: 'adaptive_setup_performance_memory', space: 'cosine' },
  policyExperiments: { name: 'adaptive_policy_experiment_memory', space: 'cosine' },
  regimeTransitions: { name: 'adaptive_regime_transition_memory', space: 'cosine' },
  operationalIncidents: { name: 'adaptive_operational_incident_memory', space: 'cosine' },
  lifetimeSummaries: { name: 'adaptive_lifetime_summary_memory', space: 'cosine' },
} as const satisfies Record<string, { name: string; space: ChromaSpace }>;

const ADAPTIVE_COLLECTIONS = {
  EPISODIC_OPPORTUNITY: COLLECTIONS.episodicOpportunities,
  SETUP_PERFORMANCE: COLLECTIONS.setupPerformance,
  POLICY_EXPERIMENT: COLLECTIONS.policyExperiments,
  REGIME_TRANSITION: COLLECTIONS.regimeTransitions,
  OPERATIONAL_INCIDENT: COLLECTIONS.operationalIncidents,
  LIFETIME_SUMMARY: COLLECTIONS.lifetimeSummaries,
} as const;

function clampCosineSimilarity(distance: number | undefined): number {
  if (!Number.isFinite(distance)) return 0;
  return Math.min(1, Math.max(0, 1 - Number(distance)));
}

function experienceCollection(featureVersion: string, embeddingVersion: string) {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  const feature = normalize(featureVersion);
  const embedding = normalize(embeddingVersion);
  if (!feature || !embedding) throw new Error('Experience collection versions are required');
  return { name: `fx-experiences-${feature}-${embedding}`, space: 'cosine' as const };
}

export function createNarrativeEmbedding(text: string, dimensions = 128): number[] {
  const embedding = Array<number>(dimensions).fill(0);
  const tokens = text.toLowerCase().match(/[a-z0-9_.-]+/g) || [];
  for (const token of tokens) {
    let hash = 2_166_136_261;
    for (let index = 0; index < token.length; index++) {
      hash ^= token.charCodeAt(index);
      hash = Math.imul(hash, 16_777_619);
    }
    const unsignedHash = hash >>> 0;
    embedding[unsignedHash % dimensions] += (unsignedHash & 1) === 0 ? 1 : -1;
  }
  const magnitude = Math.hypot(...embedding);
  if (magnitude === 0) embedding[0] = 1;
  return magnitude === 0
    ? embedding
    : embedding.map((value) => value / magnitude);
}

export function createStructuralShapeSignature(prices: readonly number[]): string {
  if (prices.length === 0 || prices.some((price) => !Number.isFinite(price))) {
    throw new Error('Structural signature prices must contain finite values');
  }
  const mean = prices.reduce((total, price) => total + price, 0) / prices.length;
  const variance = prices.reduce(
    (total, price) => total + (price - mean) ** 2,
    0
  ) / prices.length;
  const standardDeviation = Math.sqrt(variance);
  return prices.map((price, index) => {
    const zScore = standardDeviation === 0 ? 0 : (price - mean) / standardDeviation;
    return `b${index}:${zScore.toFixed(2)}`;
  }).join(' ');
}

export class ChromaMemoryHub {
  private readonly chromaUrl = (
    process.env.CHROMA_URL ||
    (process.env.CHROMA_SERVER_HOST
      ? `http://${process.env.CHROMA_SERVER_HOST}:${
          process.env.CHROMA_SERVER_HTTP_PORT || '8000'
        }`
      : '')
  ).replace(/\/$/, '');
  private readonly chromaToken = process.env.CHROMA_TOKEN?.trim();
  private readonly collectionIds = new Map<string, string>();

  get enabled(): boolean {
    return Boolean(this.chromaUrl);
  }

  async initCollections(): Promise<void> {
    if (!this.enabled) return;
    await Promise.all(
      Object.values(COLLECTIONS).map((definition) =>
        this.getCollection(definition.name, definition.space)
      )
    );
  }

  async commitExecutionMetrics(
    id: string,
    instrument: string,
    spread: number,
    slippagePips: number
  ): Promise<void> {
    await this.add(COLLECTIONS.execution, id, [spread, slippagePips], {
      instrument,
      spread,
      slippagePips,
      timestamp: Date.now(),
    });
  }

  async commitMacroEvent(
    id: string,
    instrument: string,
    description: string,
    embedding: number[]
  ): Promise<void> {
    await this.add(
      COLLECTIONS.macro,
      id,
      embedding,
      { instrument, timestamp: Date.now() },
      description
    );
  }

  async commitAdaptiveMemory(record: AdaptiveMemoryRecord): Promise<boolean> {
    if (!record.id.trim() || !record.document.trim()) {
      throw new Error('Adaptive memory requires an ID and document');
    }
    if (!this.enabled) return false;
    const embedding = record.embedding
      ? [...record.embedding]
      : createNarrativeEmbedding(record.document);
    if (embedding.length === 0 || embedding.some((value) => !Number.isFinite(value))) {
      throw new Error('Adaptive memory embedding must contain finite values');
    }
    await this.add(
      ADAPTIVE_COLLECTIONS[record.layer],
      record.id,
      embedding,
      {
        ...record.metadata,
        memoryLayer: record.layer,
        memorySchemaVersion: 'adaptive-memory-1.0.0',
      },
      record.document
    );
    return true;
  }

  async commitFxExperience(record: FxExperienceRecord): Promise<boolean> {
    if (
      !record.id.trim() || !record.document.trim() ||
      record.embedding.length === 0 || record.embedding.some((value) => !Number.isFinite(value))
    ) throw new Error('FX experience requires identity, document, and finite embedding');
    if (!this.enabled) return false;
    await this.add(
      experienceCollection(record.metadata.featureVersion, record.metadata.embeddingVersion),
      record.id,
      [...record.embedding],
      record.metadata,
      record.document
    );
    return true;
  }

  async hasFxExperience(
    featureVersion: string,
    embeddingVersion: string,
    id: string
  ): Promise<boolean> {
    if (!this.enabled) return false;
    const result = await this.get(experienceCollection(featureVersion, embeddingVersion), id);
    return (result.ids ?? []).includes(id);
  }

  async queryFxExperiences(input: {
    embedding: readonly number[];
    pair: string;
    featureVersion: string;
    embeddingVersion: string;
    setupType?: string;
    family?: FxPairFamily;
    nResults?: number;
    decisionTimeMs?: number;
  }): Promise<AdaptiveOpportunityMemoryMatch[]> {
    const nResults = input.nResults ?? 100;
    if (!Number.isInteger(nResults) || nResults < 1 || nResults > 200) {
      throw new Error('FX experience result count must be between 1 and 200');
    }
    const filters: ChromaWhere[] = [
      { featureVersion: input.featureVersion },
      { embeddingVersion: input.embeddingVersion },
      ...(input.setupType ? [{ setupType: input.setupType }] : []),
      ...(input.decisionTimeMs === undefined
        ? []
        : [{ outcomeKnownAtMs: { $lt: input.decisionTimeMs } }]),
      ...(input.family
        ? [{ [`family_${input.family}`]: true }]
        : [{ pair: input.pair }]),
    ];
    const result = await this.query(
      experienceCollection(input.featureVersion, input.embeddingVersion),
      [...input.embedding],
      { $and: filters },
      nResults
    );
    const ids = result.ids?.[0] ?? [];
    const metadatas = result.metadatas?.[0] ?? [];
    const distances = result.distances?.[0] ?? [];
    return ids.flatMap((id, index) => {
      const metadata = metadatas[index];
      return metadata ? [{ id, metadata, similarity: clampCosineSimilarity(distances[index]) }] : [];
    });
  }

  async countFxExperiences(featureVersion: string, embeddingVersion: string): Promise<number> {
    if (!this.enabled) return 0;
    const definition = experienceCollection(featureVersion, embeddingVersion);
    const collectionId = await this.getCollection(definition.name, definition.space);
    const response = await this.request(
      `${this.collectionBaseUrl()}/${encodeURIComponent(collectionId)}/count`,
      { method: 'GET', headers: this.headers() }
    );
    if (!response.ok) throw new Error(`Chroma count ${definition.name} failed: ${response.status}`);
    const count = Number(await response.json());
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Chroma count is invalid');
    return count;
  }

  async deleteFxExperiences(
    featureVersion: string,
    embeddingVersion: string,
    ids: readonly string[]
  ): Promise<void> {
    if (ids.length === 0) return;
    if (!this.enabled) throw new Error('Chroma is required for active-memory deletion');
    if (ids.some((id) => !id.trim())) throw new Error('Chroma deletion IDs must be non-empty');
    const definition = experienceCollection(featureVersion, embeddingVersion);
    const collectionId = await this.getCollection(definition.name, definition.space);
    const response = await this.request(
      `${this.collectionBaseUrl()}/${encodeURIComponent(collectionId)}/delete`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ ids: [...ids] }),
      }
    );
    if (!response.ok) throw new Error(`Chroma delete ${definition.name} failed: ${response.status}`);
  }

  async queryAdaptiveOpportunityEvidence(input: {
    embedding: readonly number[];
    setupType: string;
    side: 'BUY' | 'SELL';
    trendScoreBand: string;
    hourlyTrendDirection: string;
    volatilityRegime: string;
    structureRegime: string;
    session: string;
    featureVersion: string;
    strategyVersion: string;
    decisionTimeMs: number;
    pair?: string;
    pairGroup?: string;
    nResults?: number;
  }): Promise<AdaptiveOpportunityMemoryMatch[]> {
    const nResults = input.nResults ?? 100;
    if (!Number.isInteger(nResults) || nResults < 1 || nResults > 200) {
      throw new Error('Adaptive evidence result count must be between 1 and 200');
    }
    if (
      input.embedding.length === 0 || input.embedding.some((value) => !Number.isFinite(value)) ||
      !Number.isSafeInteger(input.decisionTimeMs)
    ) throw new Error('Adaptive evidence query requires a finite embedding and decision time');
    const filters: ChromaWhere[] = [
      { setupType: input.setupType },
      { side: input.side },
      { trendScoreBand: input.trendScoreBand },
      { hourlyTrendDirection: input.hourlyTrendDirection },
      { volatilityRegime: input.volatilityRegime },
      { structureRegime: input.structureRegime },
      { session: input.session },
      { featureVersion: input.featureVersion },
      { strategyVersion: input.strategyVersion },
      { outcomeKnownAtMs: { $lt: input.decisionTimeMs } },
      ...(input.pair ? [{ pair: input.pair }] : input.pairGroup ? [{ pairGroup: input.pairGroup }] : []),
    ];
    const result = await this.query(
      COLLECTIONS.episodicOpportunities,
      [...input.embedding],
      { $and: filters },
      nResults
    );
    const ids = result.ids?.[0] ?? [];
    const metadatas = result.metadatas?.[0] ?? [];
    const distances = result.distances?.[0] ?? [];
    return ids.flatMap((id, index) => {
      const metadata = metadatas[index];
      if (!metadata) return [];
      return [{ id, metadata, similarity: clampCosineSimilarity(distances[index]) }];
    });
  }

  async commitPatternObservation(
    id: string,
    pair: string,
    signature: string,
    regime: string,
    observedAt = Date.now()
  ): Promise<void> {
    const document = `Structural pattern state: ${regime}; Heikin-Ashi price pattern signature [${signature}] for instrument ${pair}`;
    await this.add(
      COLLECTIONS.patterns,
      id,
      createNarrativeEmbedding(document),
      {
        pair: pair.toUpperCase(),
        signature,
        regime,
        observedAt,
        isTrained: false,
      },
      document
    );
  }

  async commitStructuralObservation(input: {
    id: string;
    pair: string;
    regime: string;
    actionBias: string;
    sizeScale: number;
    takeProfitScale: number;
    stopScale: number;
    recentCloses: readonly number[];
    observedAt?: number;
  }): Promise<boolean> {
    if (input.recentCloses.length === 0 || input.recentCloses.some((value) => !Number.isFinite(value))) {
      throw new Error('Structural closes must contain finite values');
    }
    if (![input.sizeScale, input.takeProfitScale, input.stopScale].every(Number.isFinite)) {
      throw new Error('Structural scales must be finite');
    }
    if (!this.enabled) return false;
    const shapeSignature = createStructuralShapeSignature(input.recentCloses);
    const pair = input.pair.toUpperCase();
    const document = `Instrument ${pair} registered ${input.regime}; normalized five-close z-score signature [${shapeSignature}]; action bias ${input.actionBias}`;
    await this.add(
      COLLECTIONS.structures,
      input.id,
      createNarrativeEmbedding(document),
      {
        pair,
        structuralRegime: input.regime,
        actionBias: input.actionBias,
        sizeScale: input.sizeScale,
        takeProfitScale: input.takeProfitScale,
        stopScale: input.stopScale,
        lastClose: input.recentCloses[input.recentCloses.length - 1],
        shapeSignature,
        isTrained: false,
        observedAt: input.observedAt ?? Date.now(),
      },
      document
    );
    return true;
  }

  async queryPatternMatches(
    pair: string,
    signature: string,
    regime: string,
    nResults = 3
  ): Promise<PatternMemoryMatch[]> {
    if (!Number.isInteger(nResults) || nResults <= 0) {
      throw new Error('Pattern result count must be a positive integer');
    }
    const document = `Structural pattern state: ${regime}; Heikin-Ashi price pattern signature [${signature}] for instrument ${pair}`;
    const result = await this.query(
      COLLECTIONS.patterns,
      createNarrativeEmbedding(document),
      { pair: pair.toUpperCase() },
      nResults
    );
    const ids = result.ids?.[0] || [];
    const metadatas = result.metadatas?.[0] || [];
    return ids.flatMap((id, index) => {
      const metadata = metadatas[index];
      return metadata ? [{ id, metadata }] : [];
    });
  }

  async updatePatternOutcome(id: string, outcome: PatternOutcome): Promise<boolean> {
    if (![outcome.netProfitUsd, outcome.grossPips].every(Number.isFinite)) {
      throw new Error('Pattern outcome values must be finite');
    }
    if (!this.enabled) return false;
    const existing = await this.get(COLLECTIONS.patterns, id);
    const metadata = existing.metadatas?.[0];
    if (!existing.ids?.length || !metadata) return false;
    await this.update(COLLECTIONS.patterns, id, {
      ...metadata,
      exitReason: outcome.exitReason,
      netProfitUsd: outcome.netProfitUsd,
      grossPips: outcome.grossPips,
      experienceSource: outcome.source,
      executed: outcome.executed,
      actualExecution: outcome.actualExecution,
      ...(outcome.liveAuthority === undefined ? {} : { liveAuthority: outcome.liveAuthority }),
      isTrained: true,
      trainedAt: Date.now(),
    });
    return true;
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(this.chromaToken ? { Authorization: `Bearer ${this.chromaToken}` } : {}),
    };
  }

  private collectionBaseUrl(): string {
    const tenant = encodeURIComponent(
      process.env.CHROMA_TENANT?.trim() || 'default_tenant'
    );
    const database = encodeURIComponent(
      process.env.CHROMA_DATABASE?.trim() || 'default_database'
    );
    return `${this.chromaUrl}/api/v2/tenants/${tenant}/databases/${database}/collections`;
  }

  private request(input: string, init: RequestInit): Promise<Response> {
    const configuredTimeout = Number(process.env.CHROMA_REQUEST_TIMEOUT_MS || 1_000);
    const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? configuredTimeout
      : 1_000;
    return fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  }

  private async getCollection(name: string, space: ChromaSpace): Promise<string> {
    const cached = this.collectionIds.get(name);
    if (cached) return cached;
    if (!this.chromaUrl) throw new Error('ChromaDB is not configured');
    const response = await this.request(this.collectionBaseUrl(), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        name,
        get_or_create: true,
        metadata: { 'hnsw:space': space },
      }),
    });
    if (!response.ok) throw new Error(`Chroma collection ${name} failed: ${response.status}`);
    const collection = (await response.json()) as Partial<ChromaCollection>;
    if (!collection.id) throw new Error(`Chroma collection ${name} has no id`);
    this.collectionIds.set(name, collection.id);
    return collection.id;
  }

  private async add(
    definition: { name: string; space: ChromaSpace },
    id: string,
    embedding: number[],
    metadata: ChromaMetadata,
    document?: string
  ): Promise<void> {
    if (!this.enabled) return;
    const collectionId = await this.getCollection(definition.name, definition.space);
    const response = await this.request(
      `${this.collectionBaseUrl()}/${encodeURIComponent(collectionId)}/add`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          ids: [id],
          embeddings: [embedding],
          metadatas: [metadata],
          ...(document ? { documents: [document] } : {}),
        }),
      }
    );
    if (!response.ok) throw new Error(`Chroma add ${definition.name} failed: ${response.status}`);
  }

  private async query(
    definition: { name: string; space: ChromaSpace },
    embedding: number[],
    where: ChromaWhere,
    nResults: number
  ): Promise<ChromaQueryResult> {
    if (!this.enabled) return {};
    const collectionId = await this.getCollection(definition.name, definition.space);
    const response = await this.request(
      `${this.collectionBaseUrl()}/${encodeURIComponent(collectionId)}/query`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          query_embeddings: [embedding],
          n_results: nResults,
          where,
          include: ['metadatas', 'distances'],
        }),
      }
    );
    if (!response.ok) throw new Error(`Chroma query ${definition.name} failed: ${response.status}`);
    return (await response.json()) as ChromaQueryResult;
  }

  private async get(
    definition: { name: string; space: ChromaSpace },
    id: string
  ): Promise<ChromaGetResult> {
    const collectionId = await this.getCollection(definition.name, definition.space);
    const response = await this.request(
      `${this.collectionBaseUrl()}/${encodeURIComponent(collectionId)}/get`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ ids: [id], include: ['metadatas'] }),
      }
    );
    if (!response.ok) throw new Error(`Chroma get ${definition.name} failed: ${response.status}`);
    return (await response.json()) as ChromaGetResult;
  }

  private async update(
    definition: { name: string; space: ChromaSpace },
    id: string,
    metadata: ChromaMetadata
  ): Promise<void> {
    const collectionId = await this.getCollection(definition.name, definition.space);
    const response = await this.request(
      `${this.collectionBaseUrl()}/${encodeURIComponent(collectionId)}/update`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ ids: [id], metadatas: [metadata] }),
      }
    );
    if (!response.ok) throw new Error(`Chroma update ${definition.name} failed: ${response.status}`);
  }

}