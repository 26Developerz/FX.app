import { mkdir, open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export interface EmergencyTradeRecord {
  userId: string;
  oandaTradeId: string;
  instrument: string;
  direction: 'LONG' | 'SHORT';
  units: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  openedAt: Date;
}

export async function saveEmergencyTradeRecord(
  trade: EmergencyTradeRecord,
  error: unknown
): Promise<string> {
  const logPath = resolve(
    process.env.EMERGENCY_TRADE_LOG_PATH || './emergency-trades.jsonl'
  );
  await mkdir(dirname(logPath), { recursive: true });

  const file = await open(logPath, 'a', 0o600);
  try {
    await file.appendFile(
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        ...trade,
        error: error instanceof Error ? error.message : String(error),
      })}\n`
    );
    await file.sync();
  } finally {
    await file.close();
  }

  return logPath;
}