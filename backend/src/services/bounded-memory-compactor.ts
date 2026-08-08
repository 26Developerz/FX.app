import { asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';

export interface ArchivedMemoryCandidate {
  experienceId: string;
  chromaId: string;
  pair: string;
  featureVersion: string;
  embeddingVersion: string;
  informationValue: number;
  protectedMemory: boolean;
  state: 'ARCHIVED';
  archiveObject: string;
  archiveSha256: string;
}

export interface MemoryCatalogStore {
  countActive(): Promise<number>;
  countActiveByPair(): Promise<ReadonlyMap<string, number>>;
  listArchivedDeletionCandidates(): Promise<readonly ArchivedMemoryCandidate[]>;
  markRemoved(experienceIds: readonly string[], removedAt: Date): Promise<void>;
}

export interface MemoryVectorStore {
  deleteFxExperiences(
    featureVersion: string,
    embeddingVersion: string,
    ids: readonly string[]
  ): Promise<void>;
}

export interface MemoryBudgets {
  pairSoftCap: number;
  globalSoftCap: number;
  globalHardCap: number;
}

export class DrizzleMemoryCatalogStore implements MemoryCatalogStore {
  constructor(private readonly db: App['db']) {}

  async countActive(): Promise<number> {
    const [result] = await this.db.select({ count: sql<number>`count(*)::int` })
      .from(schema.activeMemoryCatalog)
      .where(ne(schema.activeMemoryCatalog.state, 'REMOVED'));
    return result?.count ?? 0;
  }

  async countActiveByPair(): Promise<ReadonlyMap<string, number>> {
    const rows = await this.db.select({
      pair: schema.activeMemoryCatalog.pair,
      count: sql<number>`count(*)::int`,
    }).from(schema.activeMemoryCatalog)
      .where(ne(schema.activeMemoryCatalog.state, 'REMOVED'))
      .groupBy(schema.activeMemoryCatalog.pair);
    return new Map(rows.map((row) => [row.pair, row.count]));
  }

  async listArchivedDeletionCandidates(): Promise<readonly ArchivedMemoryCandidate[]> {
    const rows = await this.db.select().from(schema.activeMemoryCatalog)
      .where(eq(schema.activeMemoryCatalog.state, 'ARCHIVED'))
      .orderBy(asc(schema.activeMemoryCatalog.informationValue));
    return rows.flatMap((row) => {
      if (!row.archiveObject || !row.archiveSha256) return [];
      return [{
        experienceId: row.experienceId,
        chromaId: row.chromaId,
        pair: row.pair,
        featureVersion: row.featureVersion,
        embeddingVersion: row.embeddingVersion,
        informationValue: row.informationValue,
        protectedMemory: row.protectedMemory,
        state: 'ARCHIVED' as const,
        archiveObject: row.archiveObject,
        archiveSha256: row.archiveSha256,
      }];
    });
  }

  async markRemoved(experienceIds: readonly string[], removedAt: Date): Promise<void> {
    if (experienceIds.length === 0) return;
    await this.db.update(schema.activeMemoryCatalog).set({
      state: 'REMOVED',
      removedFromChromaAt: removedAt,
      updatedAt: removedAt,
    }).where(inArray(schema.activeMemoryCatalog.experienceId, [...experienceIds]));
  }
}

const DEFAULT_BUDGETS: MemoryBudgets = {
  pairSoftCap: 5_000,
  globalSoftCap: 100_000,
  globalHardCap: 120_000,
};

export class BoundedMemoryCompactor {
  constructor(
    private readonly catalog: MemoryCatalogStore,
    private readonly vectors: MemoryVectorStore,
    private readonly budgets: MemoryBudgets = DEFAULT_BUDGETS
  ) {
    if (
      !Number.isSafeInteger(budgets.pairSoftCap) || budgets.pairSoftCap < 1 ||
      !Number.isSafeInteger(budgets.globalSoftCap) || budgets.globalSoftCap < 1 ||
      !Number.isSafeInteger(budgets.globalHardCap) ||
      budgets.globalHardCap < budgets.globalSoftCap
    ) throw new Error('Invalid active-memory budgets');
  }

  async compact(): Promise<{ removed: number; remaining: number }> {
    const activeCount = await this.catalog.countActive();
    const pairCounts = await this.catalog.countActiveByPair();
    const candidates = (await this.catalog.listArchivedDeletionCandidates())
      .filter((candidate) => this.isDeletionEligible(candidate))
      .sort((left, right) =>
        left.informationValue - right.informationValue ||
        left.experienceId.localeCompare(right.experienceId)
      );
    const selected = new Map<string, ArchivedMemoryCandidate>();
    for (const [pair, count] of pairCounts) {
      let excess = Math.max(0, count - this.budgets.pairSoftCap);
      for (const candidate of candidates) {
        if (excess === 0) break;
        if (candidate.pair !== pair || selected.has(candidate.experienceId)) continue;
        selected.set(candidate.experienceId, candidate);
        excess -= 1;
      }
    }
    let globalExcess = Math.max(0, activeCount - selected.size - this.budgets.globalSoftCap);
    for (const candidate of candidates) {
      if (globalExcess === 0) break;
      if (selected.has(candidate.experienceId)) continue;
      selected.set(candidate.experienceId, candidate);
      globalExcess -= 1;
    }
    const grouped = new Map<string, ArchivedMemoryCandidate[]>();
    for (const candidate of selected.values()) {
      const key = `${candidate.featureVersion}\0${candidate.embeddingVersion}`;
      grouped.set(key, [...(grouped.get(key) ?? []), candidate]);
    }
    for (const group of grouped.values()) {
      const first = group[0];
      await this.vectors.deleteFxExperiences(
        first.featureVersion,
        first.embeddingVersion,
        group.map((candidate) => candidate.chromaId)
      );
      await this.catalog.markRemoved(
        group.map((candidate) => candidate.experienceId),
        new Date()
      );
    }
    const remaining = activeCount - selected.size;
    if (remaining > this.budgets.globalHardCap) {
      throw new Error(
        `Active Chroma memory remains above hard cap: ${remaining}/${this.budgets.globalHardCap}`
      );
    }
    return { removed: selected.size, remaining };
  }

  private isDeletionEligible(candidate: ArchivedMemoryCandidate): boolean {
    return candidate.state === 'ARCHIVED' &&
      !candidate.protectedMemory &&
      candidate.archiveObject.trim().length > 0 &&
      /^[a-f0-9]{64}$/i.test(candidate.archiveSha256) &&
      Number.isFinite(candidate.informationValue);
  }
}