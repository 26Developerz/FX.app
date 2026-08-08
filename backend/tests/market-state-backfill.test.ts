import { describe, expect, test } from 'bun:test';
import {
  scoreRepresentativeMemory,
  selectRepresentativeMemory,
} from '../src/scripts/backfill-market-state-memory';

describe('market-state memory backfill selection', () => {
  test('keeps novel and tail outcomes while skipping redundant weak evidence', () => {
    expect(selectRepresentativeMemory({
      novelty: 0.8, confidence: 0.1, netReturnR: 0.1,
      maximumFavorableExcursionR: 0.2, maximumAdverseExcursionR: -0.1,
    })).toBe(true);
    expect(selectRepresentativeMemory({
      novelty: 0.1, confidence: 0.1, netReturnR: -1,
      maximumFavorableExcursionR: 0.1, maximumAdverseExcursionR: -1,
    })).toBe(true);
    expect(selectRepresentativeMemory({
      novelty: 0.1, confidence: 0.1, netReturnR: 0.05,
      maximumFavorableExcursionR: 0.1, maximumAdverseExcursionR: -0.05,
    })).toBe(false);
  });

  test('produces finite non-negative information value', () => {
    expect(scoreRepresentativeMemory({
      novelty: 0.7, confidence: 0.8, netReturnR: 2,
      maximumFavorableExcursionR: 2.5, maximumAdverseExcursionR: -0.5,
    })).toBeGreaterThan(0);
  });
});