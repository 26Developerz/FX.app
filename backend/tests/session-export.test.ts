import { describe, expect, test } from 'bun:test';
import { buildSessionExport } from '../src/services/session-export';

describe('buildSessionExport', () => {
  test('aggregates all realized outcomes globally', () => {
    const payload = buildSessionExport(
      [
        {
          id: 'global-win',
          instrument: 'AUD_JPY',
          direction: 'LONG',
          entryPrice: 95,
          currentPrice: 95.1,
          pnl: 12.345,
          status: 'closed',
          openedAt: new Date('2026-07-27T01:00:00.000Z'),
        },
        {
          id: 'western-loss',
          instrument: 'EUR_USD',
          direction: 'SHORT',
          entryPrice: 1.17,
          currentPrice: 1.171,
          pnl: -7.1,
          status: 'closed',
          openedAt: new Date('2026-07-27T14:00:00.000Z'),
        },
        {
          id: 'open-trade',
          instrument: 'GBP_USD',
          direction: 'LONG',
          entryPrice: 1.34,
          currentPrice: 1.341,
          pnl: 3,
          status: 'open',
          openedAt: new Date('2026-07-27T15:00:00.000Z'),
        },
      ],
      new Date('2026-07-27T16:00:00.000Z')
    );

    expect(payload.metrics).toEqual({
      wins: 1,
      losses: 1,
      total_pnl: 5.25,
      win_rate: 0.5,
    });
    expect(payload.history[2].exit_price).toBeNull();
  });
});