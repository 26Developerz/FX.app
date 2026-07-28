import { describe, expect, test } from 'bun:test';
import {
  evaluatePrecisionEntry,
  selectPrecisionEntry,
  type PrecisionEntryConditions,
  type StrategyCandle,
} from '../src/services/precision-entry-strategy';

function candlesFromCloses(closes: number[]): StrategyCandle[] {
  return closes.map((close, index) => {
    const previousClose = closes[Math.max(index - 1, 0)];
    return {
      time: new Date(index * 60_000).toISOString(),
      open: previousClose,
      high: Math.max(previousClose, close) + 0.0003,
      low: Math.min(previousClose, close) - 0.0003,
      close,
    };
  });
}

function bullishAnchor(): StrategyCandle[] {
  return candlesFromCloses(
    Array.from({ length: 60 }, (_, index) => 1 + index * 0.0005)
  );
}

function moderateBullishMomentum(): StrategyCandle[] {
  const closes = Array.from({ length: 45 }, (_, index) =>
    1 + index * 0.00015 + (index % 3 === 0 ? -0.00012 : 0)
  );
  return candlesFromCloses(closes);
}

function validConditions(
  direction: 'LONG' | 'SHORT'
): PrecisionEntryConditions {
  const isLong = direction === 'LONG';
  return {
    anchorDirection: direction,
    m15Ema21: 1,
    m15Dmi: isLong
      ? { plusDi: 30, minusDi: 18 }
      : { plusDi: 18, minusDi: 30 },
    m5Rsi10: isLong ? 58 : 42,
    m1Ema9: 1,
    m1PreviousDmi: isLong
      ? { plusDi: 19, minusDi: 20 }
      : { plusDi: 20, minusDi: 19 },
    m1Dmi: isLong
      ? { plusDi: 21, minusDi: 19 }
      : { plusDi: 19, minusDi: 21 },
    pullbackConfirmed: true,
    m1Close: isLong ? 1.0001 : 0.9999,
  };
}

describe('selectPrecisionEntry', () => {
  test('emits LONG and SHORT when every timeframe agrees', () => {
    expect(selectPrecisionEntry(validConditions('LONG'))).toBe('LONG');
    expect(selectPrecisionEntry(validConditions('SHORT'))).toBe('SHORT');
  });

  test('requires a fresh directional crossover and EMA pullback', () => {
    expect(
      selectPrecisionEntry({
        ...validConditions('LONG'),
        m1PreviousDmi: { plusDi: 21, minusDi: 19 },
      })
    ).toBeNull();
    expect(
      selectPrecisionEntry({
        ...validConditions('LONG'),
        pullbackConfirmed: false,
      })
    ).toBeNull();
  });

  test('enforces the defined M5 RSI10 ranges', () => {
    expect(
      selectPrecisionEntry({ ...validConditions('LONG'), m5Rsi10: 70 })
    ).toBeNull();
    expect(
      selectPrecisionEntry({ ...validConditions('SHORT'), m5Rsi10: 30 })
    ).toBeNull();
  });
});

test('returns no signal without enough history', () => {
  expect(
    evaluatePrecisionEntry(
      candlesFromCloses(Array(20).fill(1)),
      candlesFromCloses(Array(20).fill(1)),
      candlesFromCloses(Array(20).fill(1))
    )
  ).toBeNull();
});

describe('precision entry filters', () => {
  test('rejects an entry when the 15m anchor direction does not agree', () => {
    const m1 = candlesFromCloses(
      Array.from({ length: 60 }, (_, index) => 1 + index * 0.0001)
    );
    const bearishM15 = candlesFromCloses(
      Array.from({ length: 60 }, (_, index) => 2 - index * 0.0005)
    );
    const snapshot = evaluatePrecisionEntry(m1, moderateBullishMomentum(), bearishM15);

    expect(snapshot?.anchorDirection).toBe('SHORT');
    expect(snapshot?.signal).toBeNull();
  });

  test('rejects M5 RSI10 outside the defined LONG range', () => {
    const m1 = candlesFromCloses(
      Array.from({ length: 60 }, (_, index) => 1 + index * 0.0001)
    );
    const overboughtM5 = candlesFromCloses(
      Array.from({ length: 45 }, (_, index) => 1 + index * 0.001)
    );
    const snapshot = evaluatePrecisionEntry(m1, overboughtM5, bullishAnchor());

    expect(snapshot?.m5Rsi10).toBe(100);
    expect(snapshot?.signal).toBeNull();
  });

  test('rejects malformed candles', () => {
    const malformed = bullishAnchor();
    malformed[59] = { ...malformed[59], high: malformed[59].low - 1 };
    expect(
      evaluatePrecisionEntry(malformed, moderateBullishMomentum(), bullishAnchor())
    ).toBeNull();
  });
});