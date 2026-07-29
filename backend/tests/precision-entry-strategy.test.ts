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
  const pullbackCandle: StrategyCandle = {
    time: new Date().toISOString(),
    open: 1,
    high: 1.001,
    low: 0.999,
    close: isLong ? 1.0001 : 0.9999,
  };
  return {
    anchorDirection: direction,
    m15Ema21: 1,
    m5Rsi10: isLong ? 58 : 42,
    m1Ema9: 1,
    m1Ema21: 1,
    pullbackConfirmed: true,
    reversalDirection: direction,
    reversalPattern: 'REJECTION',
    pullbackCandle,
    pullbackExtreme: isLong ? pullbackCandle.low : pullbackCandle.high,
    m1Close: isLong ? 1.0001 : 0.9999,
  };
}

describe('selectPrecisionEntry', () => {
  test('emits LONG and SHORT when every timeframe agrees', () => {
    expect(selectPrecisionEntry(validConditions('LONG'))).toBe('LONG');
    expect(selectPrecisionEntry(validConditions('SHORT'))).toBe('SHORT');
  });

  test('requires a directional reversal candle and EMA pullback', () => {
    expect(
      selectPrecisionEntry({
        ...validConditions('LONG'),
        reversalDirection: 'SHORT',
      })
    ).toBeNull();
    expect(
      selectPrecisionEntry({
        ...validConditions('LONG'),
        pullbackConfirmed: false,
      })
    ).toBeNull();
  });

  test('requires a strict close beyond EMA9', () => {
    expect(
      selectPrecisionEntry({ ...validConditions('LONG'), m1Close: 1 })
    ).toBeNull();
    expect(
      selectPrecisionEntry({ ...validConditions('SHORT'), m1Close: 1 })
    ).toBeNull();
  });

  test('allows strong momentum without upper or lower RSI caps', () => {
    expect(
      selectPrecisionEntry({ ...validConditions('LONG'), m5Rsi10: 85 })
    ).toBe('LONG');
    expect(
      selectPrecisionEntry({ ...validConditions('SHORT'), m5Rsi10: 15 })
    ).toBe('SHORT');
    expect(
      selectPrecisionEntry({ ...validConditions('LONG'), m5Rsi10: 50 })
    ).toBeNull();
    expect(
      selectPrecisionEntry({ ...validConditions('SHORT'), m5Rsi10: 50 })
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

  test('accepts overbought M5 RSI10 when price action confirms LONG', () => {
    const m1 = candlesFromCloses(
      Array.from({ length: 60 }, (_, index) => 1 + index * 0.0001)
    );
    const previous = m1.at(-2)!;
    m1[m1.length - 1] = {
      ...m1.at(-1)!,
      open: previous.close - 0.0002,
      low: previous.close - 0.002,
      high: previous.close + 0.0005,
      close: previous.close + 0.0003,
    };
    const overboughtM5 = candlesFromCloses(
      Array.from({ length: 45 }, (_, index) => 1 + index * 0.001)
    );
    const snapshot = evaluatePrecisionEntry(m1, overboughtM5, bullishAnchor());

    expect(snapshot?.m5Rsi10).toBe(100);
    expect(snapshot?.anchorDirection).toBe('LONG');
    expect(snapshot?.reversalDirection).toBe('LONG');
    expect(snapshot?.signal).toBe('LONG');
  });

  test('accepts a bullish engulfing candle at the M1 EMA', () => {
    const m1 = candlesFromCloses(
      Array.from({ length: 60 }, (_, index) => 1 + index * 0.0001)
    );
    const baseline = m1.at(-3)!.close;
    m1[m1.length - 2] = {
      ...m1.at(-2)!,
      open: baseline + 0.0002,
      high: baseline + 0.0003,
      low: baseline - 0.0001,
      close: baseline,
    };
    m1[m1.length - 1] = {
      ...m1.at(-1)!,
      open: baseline - 0.0002,
      high: baseline + 0.0005,
      low: baseline - 0.0003,
      close: baseline + 0.0004,
    };

    const snapshot = evaluatePrecisionEntry(
      m1,
      moderateBullishMomentum(),
      bullishAnchor()
    );

    expect(snapshot?.reversalPattern).toBe('ENGULFING');
    expect(snapshot?.pullbackExtreme).toBe(
      Math.min(m1.at(-2)!.low, m1.at(-1)!.low)
    );
    expect(snapshot?.signal).toBe('LONG');
  });

  test('accepts oversold momentum when a bearish rejection confirms SHORT', () => {
    const m1 = candlesFromCloses(
      Array.from({ length: 60 }, (_, index) => 2 - index * 0.0001)
    );
    const previous = m1.at(-2)!;
    m1[m1.length - 1] = {
      ...m1.at(-1)!,
      open: previous.close + 0.0002,
      high: previous.close + 0.002,
      low: previous.close - 0.0005,
      close: previous.close - 0.0003,
    };
    const oversoldM5 = candlesFromCloses(
      Array.from({ length: 45 }, (_, index) => 2 - index * 0.001)
    );
    const bearishM15 = candlesFromCloses(
      Array.from({ length: 60 }, (_, index) => 2 - index * 0.0005)
    );

    const snapshot = evaluatePrecisionEntry(m1, oversoldM5, bearishM15);

    expect(snapshot?.m5Rsi10).toBe(0);
    expect(snapshot?.reversalPattern).toBe('REJECTION');
    expect(snapshot?.pullbackExtreme).toBe(
      Math.max(m1.at(-2)!.high, m1.at(-1)!.high)
    );
    expect(snapshot?.signal).toBe('SHORT');
  });

  test('rejects malformed candles', () => {
    const malformed = bullishAnchor();
    malformed[59] = { ...malformed[59], high: malformed[59].low - 1 };
    expect(
      evaluatePrecisionEntry(malformed, moderateBullishMomentum(), bullishAnchor())
    ).toBeNull();
  });
});