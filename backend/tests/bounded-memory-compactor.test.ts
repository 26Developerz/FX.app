import { describe, expect, test } from 'bun:test';
import {
  BoundedMemoryCompactor,
  type ArchivedMemoryCandidate,
  type MemoryCatalogStore,
} from '../src/services/bounded-memory-compactor';

const hash = 'a'.repeat(64);

function candidate(
  experienceId: string,
  pair: string,
  informationValue: number,
  overrides: Partial<ArchivedMemoryCandidate> = {}
): ArchivedMemoryCandidate {
  return {
    experienceId,
    chromaId: `chroma-${experienceId}`,
    pair,
    featureVersion: 'features-1',
    embeddingVersion: 'embedding-1',
    informationValue,
    protectedMemory: false,
    state: 'ARCHIVED',
    archiveObject: `memory/${experienceId}.jsonl.gz`,
    archiveSha256: hash,
    ...overrides,
  };
}

describe('BoundedMemoryCompactor', () => {
  test('removes lowest-value verified pair excess and never protected memory', async () => {
    const candidates = [
      candidate('low', 'EURUSD', 1),
      candidate('protected', 'EURUSD', 0, { protectedMemory: true }),
      candidate('high', 'EURUSD', 10),
    ];
    const removed: string[] = [];
    const deleted: string[] = [];
    const catalog: MemoryCatalogStore = {
      countActive: async () => 3,
      countActiveByPair: async () => new Map([['EURUSD', 3]]),
      listArchivedDeletionCandidates: async () => candidates,
      markRemoved: async (ids) => { removed.push(...ids); },
    };
    const compactor = new BoundedMemoryCompactor(catalog, {
      deleteFxExperiences: async (_feature, _embedding, ids) => { deleted.push(...ids); },
    }, { pairSoftCap: 2, globalSoftCap: 10, globalHardCap: 12 });

    expect(await compactor.compact()).toEqual({ removed: 1, remaining: 2 });
    expect(deleted).toEqual(['chroma-low']);
    expect(removed).toEqual(['low']);
  });

  test('does not mark catalog rows removed when Chroma deletion fails', async () => {
    let marked = false;
    const catalog: MemoryCatalogStore = {
      countActive: async () => 2,
      countActiveByPair: async () => new Map([['EURUSD', 2]]),
      listArchivedDeletionCandidates: async () => [candidate('low', 'EURUSD', 1)],
      markRemoved: async () => { marked = true; },
    };
    const compactor = new BoundedMemoryCompactor(catalog, {
      deleteFxExperiences: async () => { throw new Error('Chroma unavailable'); },
    }, { pairSoftCap: 1, globalSoftCap: 10, globalHardCap: 12 });

    expect(compactor.compact()).rejects.toThrow('Chroma unavailable');
    expect(marked).toBe(false);
  });
});