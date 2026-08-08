import { describe, expect, test } from 'bun:test';
import { StreamingAtrCalculator } from '../src/services/streaming-atr-calculator';

function candle(close: number, range = 2) {
  return {
    open: close - 0.25,
    high: close + range / 2,
    low: close - range / 2,
    close,
  };
}

describe('StreamingAtrCalculator', () => {
  test('initializes after a complete true-range window', () => {
    const calculator = new StreamingAtrCalculator(3);
    expect(calculator.update('EUR/USD', candle(10))).toBeNull();
    expect(calculator.update('EUR/USD', candle(11))).toBeNull();
    expect(calculator.update('EUR/USD', candle(12))).toBeNull();
    expect(calculator.update('EUR/USD', candle(13))).toBe(2);
  });

  test('applies Wilder smoothing to subsequent completed candles', () => {
    const calculator = new StreamingAtrCalculator(2);
    calculator.update('USD/JPY', candle(100));
    calculator.update('USD/JPY', candle(101));
    expect(calculator.update('USD/JPY', candle(102))).toBe(2);
    expect(calculator.update('USD/JPY', candle(105, 4))).toBe(3.5);
    expect(calculator.getLatest('usdjpy')).toBe(3.5);
  });

  test('rejects malformed pair and candle input', () => {
    const calculator = new StreamingAtrCalculator();
    expect(() => calculator.update('EUR', candle(1))).toThrow('Invalid FX pair');
    expect(() => calculator.update('EUR/USD', {
      open: 1,
      high: 0,
      low: 1,
      close: 1,
    })).toThrow('high must not be below low');
  });
});