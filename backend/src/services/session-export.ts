import { mkdir, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { PositionSide } from './trade-risk.js';

export interface SessionExportTrade {
  id: string;
  timestamp: string;
  symbol: string;
  direction: PositionSide;
  entry_price: number;
  exit_price: number | null;
  pnl: number | null;
  status: 'OPEN' | 'CLOSED' | 'CANCELLED';
}

export interface SessionExportMetrics {
  wins: number;
  losses: number;
  total_pnl: number;
  win_rate: number;
}

interface PersistedTradeRow {
  id: string;
  instrument: string;
  direction: PositionSide;
  entryPrice: number;
  currentPrice: number | null;
  pnl: number | null;
  status: 'open' | 'closed' | 'cancelled';
  openedAt: Date;
}

export interface SessionExportPayload {
  exported_at: string;
  metrics: SessionExportMetrics;
  history: SessionExportTrade[];
}

export function buildSessionExport(
  rows: PersistedTradeRow[],
  exportedAt = new Date()
): SessionExportPayload {
  const metrics: SessionExportMetrics = {
    wins: 0,
    losses: 0,
    total_pnl: 0,
    win_rate: 0,
  };

  const history = rows.map((row): SessionExportTrade => {
    const pnl = row.pnl;

    if (row.status === 'closed' && pnl !== null) {
      if (pnl > 0) metrics.wins++;
      else metrics.losses++;
      metrics.total_pnl += pnl;
    }

    return {
      id: row.id,
      timestamp: row.openedAt.toISOString(),
      symbol: row.instrument,
      direction: row.direction,
      entry_price: row.entryPrice,
      exit_price: row.status === 'closed' ? row.currentPrice : null,
      pnl,
      status: row.status.toUpperCase() as SessionExportTrade['status'],
    };
  });

  const finalizedTrades = metrics.wins + metrics.losses;
  metrics.total_pnl = Number(metrics.total_pnl.toFixed(2));
  metrics.win_rate = finalizedTrades > 0 ? metrics.wins / finalizedTrades : 0;

  return {
    exported_at: exportedAt.toISOString(),
    metrics,
    history,
  };
}

export async function writeSessionExport(
  payload: SessionExportPayload,
  exportDirectory = process.env.SESSION_EXPORT_DIR || './exports'
): Promise<string> {
  const directory = resolve(exportDirectory);
  await mkdir(directory, { recursive: true });

  const timestamp = payload.exported_at.replace(/[:.]/g, '-');
  const filename = `trading_metrics_${timestamp}.json`;
  const targetPath = resolve(directory, filename);
  const temporaryPath = `${targetPath}.tmp`;

  await writeFile(temporaryPath, JSON.stringify(payload, null, 2), 'utf8');
  await rename(temporaryPath, targetPath);

  return filename;
}