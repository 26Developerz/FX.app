import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { saveEmergencyTradeRecord } from '../src/services/trade-logger';

test('durably appends a restricted emergency trade record', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'algoedgefx-trades-'));
  const logPath = join(directory, 'emergency.jsonl');
  const previousLogPath = process.env.EMERGENCY_TRADE_LOG_PATH;
  process.env.EMERGENCY_TRADE_LOG_PATH = logPath;

  try {
    const savedPath = await saveEmergencyTradeRecord(
      {
        userId: 'user-1',
        oandaTradeId: 'trade-1',
        instrument: 'CAD_JPY',
        direction: 'SHORT',
        units: 1,
        entryPrice: 116.129,
        stopLoss: 117.29,
        takeProfit: 112.645,
        openedAt: new Date('2026-07-28T16:06:11.000Z'),
      },
      new Error('database unavailable')
    );

    expect(savedPath).toBe(logPath);
    const record = JSON.parse((await readFile(logPath, 'utf8')).trim());
    expect(record).toMatchObject({
      oandaTradeId: 'trade-1',
      instrument: 'CAD_JPY',
      error: 'database unavailable',
    });
    expect((await stat(logPath)).mode & 0o777).toBe(0o600);
  } finally {
    if (previousLogPath === undefined) {
      delete process.env.EMERGENCY_TRADE_LOG_PATH;
    } else {
      process.env.EMERGENCY_TRADE_LOG_PATH = previousLogPath;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
