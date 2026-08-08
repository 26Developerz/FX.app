import { describe, expect, test } from 'bun:test';
import { calculateDurablePatternSignature } from '../src/services/durable-pattern-signature-service';

const candles = Array.from({ length: 12 }, (_, index) => ({
  timestampMs: 1_785_600_000_000 + index * 300_000,
  open: 1.1 + index * 0.0001,
  high: 1.1003 + index * 0.0001,
  low: 1.0998 + index * 0.0001,
  close: 1.1002 + index * 0.0001,
}));

describe('calculateDurablePatternSignature', () => {
  test('uses the latest ten chronological durable candles', () => {
    const result = calculateDurablePatternSignature(candles);
    expect(result).toMatchObject({
      throughTimestampMs: candles.at(-1)!.timestampMs,
      candleCount: 10,
      regime: 'REGIME:BULLISH_CONTINUATION_STRONG',
    });
    expect(result?.signature.split(' ')).toHaveLength(10);
  });

  test('waits for the strategy minimum and rejects unordered timestamps', () => {
    expect(calculateDurablePatternSignature(candles.slice(0, 4))).toBeNull();
    expect(() => calculateDurablePatternSignature([
      ...candles.slice(0, 5),
      { ...candles[5], timestampMs: candles[4].timestampMs },
    ])).toThrow('strictly increasing timestamps');
  });
});