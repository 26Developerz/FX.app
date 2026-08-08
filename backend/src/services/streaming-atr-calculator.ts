import type { RawCandle } from './market-pattern-advisor.js';

interface AtrState {
  candles: RawCandle[];
  value: number | null;
}

function validateCandle(candle: RawCandle): void {
  const values = [candle.open, candle.high, candle.low, candle.close];
  if (values.some((value) => !Number.isFinite(value))) {
    throw new Error('ATR candle values must be finite');
  }
  if (candle.high < candle.low) throw new Error('ATR candle high must not be below low');
}

export class StreamingAtrCalculator {
  private readonly states = new Map<string, AtrState>();

  constructor(private readonly period = 14) {
    if (!Number.isInteger(period) || period <= 0) {
      throw new Error('ATR period must be a positive integer');
    }
  }

  update(pair: string, candle: RawCandle): number | null {
    const normalizedPair = pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
    if (!/^[A-Z]{6}$/.test(normalizedPair)) throw new Error(`Invalid FX pair: ${pair}`);
    validateCandle(candle);

    const state = this.states.get(normalizedPair) || { candles: [], value: null };
    state.candles.push({ ...candle });
    if (state.candles.length > this.period + 1) state.candles.shift();

    if (state.candles.length < this.period + 1) {
      this.states.set(normalizedPair, state);
      return null;
    }

    const latestTrueRange = this.trueRange(
      state.candles[state.candles.length - 1],
      state.candles[state.candles.length - 2]
    );
    if (state.value === null) {
      let total = 0;
      for (let index = 1; index < state.candles.length; index += 1) {
        total += this.trueRange(state.candles[index], state.candles[index - 1]);
      }
      state.value = total / this.period;
    } else {
      state.value = ((state.value * (this.period - 1)) + latestTrueRange) / this.period;
    }
    this.states.set(normalizedPair, state);
    return state.value;
  }

  getLatest(pair: string): number | null {
    const normalizedPair = pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
    return this.states.get(normalizedPair)?.value ?? null;
  }

  private trueRange(current: RawCandle, previous: RawCandle): number {
    return Math.max(
      current.high - current.low,
      Math.abs(current.high - previous.close),
      Math.abs(current.low - previous.close)
    );
  }
}