export type TrendAlignment = 'LONG_ONLY' | 'SHORT_ONLY' | 'NO_ALIGNMENT';

export class TechnicalIndicatorEngine {
  static calculateEMA(prices: readonly number[], period: number): number {
    if (!Number.isInteger(period) || period <= 0) {
      throw new Error('EMA period must be a positive integer');
    }
    if (prices.length < period) return 0;

    let currentEma = 0;
    for (let index = 0; index < period; index += 1) {
      const price = prices[index];
      if (!Number.isFinite(price)) throw new Error('EMA prices must be finite');
      currentEma += price;
    }
    currentEma /= period;

    const multiplier = 2 / (period + 1);
    for (let index = period; index < prices.length; index += 1) {
      const price = prices[index];
      if (!Number.isFinite(price)) throw new Error('EMA prices must be finite');
      currentEma = (price - currentEma) * multiplier + currentEma;
    }

    return currentEma;
  }

  static checkTrendAlignment(
    oneHourPrices: readonly number[],
    fiveMinutePrices: readonly number[]
  ): TrendAlignment {
    if (oneHourPrices.length < 200 || fiveMinutePrices.length < 21) {
      return 'NO_ALIGNMENT';
    }

    const macroEma = this.calculateEMA(oneHourPrices, 200);
    const fastMicroEma = this.calculateEMA(fiveMinutePrices, 9);
    const slowMicroEma = this.calculateEMA(fiveMinutePrices, 21);
    const latestMacroClose = oneHourPrices[oneHourPrices.length - 1];

    if (latestMacroClose > macroEma && fastMicroEma > slowMicroEma) {
      return 'LONG_ONLY';
    }
    if (latestMacroClose < macroEma && fastMicroEma < slowMicroEma) {
      return 'SHORT_ONLY';
    }
    return 'NO_ALIGNMENT';
  }
}