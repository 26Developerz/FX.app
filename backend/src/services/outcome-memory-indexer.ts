import { asc, eq } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import type { PatternOutcome } from './chroma-memory-hub.js';
import dashboard from './dashboard.js';

export interface OutcomeMemoryWriter {
  updateOutcome(documentId: string, outcome: PatternOutcome): Promise<boolean>;
}

export class OutcomeMemoryIndexer {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: App['db'],
    private readonly memory: OutcomeMemoryWriter,
    private readonly intervalMs = 30_000
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runOnce().catch((error) => {
      dashboard.logExecution(
        `[Outcome Memory] Indexing batch failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'WARN'
      );
    }), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce(limit = 50): Promise<number> {
    if (this.running) return 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new Error('Outcome index batch limit must be between 1 and 500');
    }
    this.running = true;
    try {
      const pending = await this.db.select().from(schema.opportunityOutcomes)
        .where(eq(schema.opportunityOutcomes.indexState, 'PENDING'))
        .orderBy(asc(schema.opportunityOutcomes.outcomeKnownAt))
        .limit(limit);
      let indexed = 0;
      for (const outcome of pending) {
        if (!outcome.patternDocumentId) continue;
        if (
          (outcome.experienceSource !== 'BACKTEST' && outcome.experienceSource !== 'LIVE') ||
          outcome.executed === null || outcome.actualExecution === null
        ) continue;
        const updated = await this.memory.updateOutcome(outcome.patternDocumentId, {
          exitReason: outcome.label === 'TARGET_BEFORE_STOP'
            ? 'TAKE_PROFIT'
            : outcome.label === 'STOP_BEFORE_TARGET'
              ? 'STOP_LOSS'
              : 'MANUAL',
          netProfitUsd: Number(outcome.netProfitUsd),
          grossPips: Number(outcome.grossPips),
          source: outcome.experienceSource,
          executed: outcome.executed,
          actualExecution: outcome.actualExecution,
          ...(outcome.liveAuthority === null ? {} : { liveAuthority: outcome.liveAuthority }),
        });
        if (!updated) continue;
        await this.db.update(schema.opportunityOutcomes).set({
          indexState: 'INDEXED',
          indexedAt: new Date(),
        }).where(eq(schema.opportunityOutcomes.outcomeId, outcome.outcomeId));
        indexed += 1;
      }
      return indexed;
    } finally {
      this.running = false;
    }
  }
}