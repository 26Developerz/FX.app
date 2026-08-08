import { describe, expect, test } from 'bun:test';
import { StructuralMemoryAdvisor } from '../src/services/structural-memory-advisor';

function breakoutCandles() {
  return [
    ...Array.from({ length: 8 }, () => ({
      open: 1.084,
      high: 1.085,
      low: 1.083,
      close: 1.0842,
    })),
    ...Array.from({ length: 4 }, () => ({
      open: 1.0855,
      high: 1.089,
      low: 1.085,
      close: 1.088,
    })),
    { open: 1.0875, high: 1.088, low: 1.086, close: 1.0865 },
    { open: 1.0865, high: 1.087, low: 1.0855, close: 1.086 },
    { open: 1.086, high: 1.087, low: 1.0851, close: 1.0865 },
  ];
}

describe('StructuralMemoryAdvisor', () => {
  test('persists valid profiles and returns the successful tracking token', async () => {
    const commits: Array<Record<string, unknown>> = [];
    const advisor = new StructuralMemoryAdvisor({
      async commitStructuralObservation(input) {
        commits.push(input);
        return true;
      },
    });
    const profile = await advisor.analyze('eurusd', breakoutCandles());
    expect(profile.regime).toBe('STRUCTURE:BREAKOUT_PULLBACK_VALIDATED');
    expect(profile.chromaDocumentId).toStartWith('struct_EURUSD_');
    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      id: profile.chromaDocumentId,
      pair: 'EUR/USD',
      sizeScale: 1.5,
    });
  });

  test('does not persist insufficient or invalid profiles', async () => {
    let commitCount = 0;
    const advisor = new StructuralMemoryAdvisor({
      async commitStructuralObservation() {
        commitCount += 1;
        return true;
      },
    });
    expect((await advisor.analyze('EUR/USD', [])).chromaDocumentId).toBeNull();
    const invalid = breakoutCandles();
    invalid[0] = { open: 2, high: 1, low: 0, close: 2 };
    expect((await advisor.analyze('EUR/USD', invalid)).chromaDocumentId).toBeNull();
    expect(commitCount).toBe(0);
  });

  test('does not return a tracking token when Chroma is unavailable', async () => {
    const advisor = new StructuralMemoryAdvisor({
      async commitStructuralObservation() {
        return false;
      },
    });
    const profile = await advisor.analyze('EUR/USD', breakoutCandles());
    expect(profile.regime).toBe('STRUCTURE:BREAKOUT_PULLBACK_VALIDATED');
    expect(profile.chromaDocumentId).toBeNull();
  });

  test('keeps deterministic analysis available when Chroma throws', async () => {
    const advisor = new StructuralMemoryAdvisor({
      async commitStructuralObservation() {
        throw new Error('Chroma unavailable');
      },
    });
    const profile = await advisor.analyze('EUR/USD', breakoutCandles());
    expect(profile.regime).toBe('STRUCTURE:BREAKOUT_PULLBACK_VALIDATED');
    expect(profile.chromaDocumentId).toBeNull();
  });
});