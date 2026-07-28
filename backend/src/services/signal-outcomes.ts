import { and, eq } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';

export async function updateSignalOutcome(
  app: App,
  signalHistoryId: string | null,
  realizedPnl: number,
  _closedAt: Date
): Promise<void> {
  if (!signalHistoryId) return;

  const outcome = realizedPnl > 0 ? 'WIN' : 'LOSS';
  await app.db
    .update(schema.signalHistory)
    .set({ outcome })
    .where(
      and(
        eq(schema.signalHistory.id, signalHistoryId),
        eq(schema.signalHistory.outcome, 'PENDING')
      )
    );
}