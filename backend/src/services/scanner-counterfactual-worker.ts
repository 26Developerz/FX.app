import { and, asc, eq, gt, lte } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import { COUNTERFACTUAL_MAX_FIVE_MINUTE_BARS } from './counterfactual-reconciliation-engine.js';
import type { OpportunityCandidate } from './multi-opportunity-scanner.js';
import { evaluateScannerCandidateCounterfactual } from './scanner-counterfactual-evaluator.js';
import dashboard from './dashboard.js';

export class ScannerCounterfactualWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: App['db'],
    private readonly intervalMs = 60_000
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runOnce().catch((error) => {
      dashboard.logExecution(
        `[Scanner Outcomes] Counterfactual batch failed: ${error instanceof Error ? error.message : String(error)}`,
        'WARN'
      );
    }), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce(limit = 100): Promise<number> {
    if (this.running) return 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new Error('Scanner counterfactual batch limit must be between 1 and 500');
    }
    this.running = true;
    try {
      const candidates = await this.db.select().from(schema.scannerCandidates)
        .where(eq(schema.scannerCandidates.intentCreated, false))
        .orderBy(asc(schema.scannerCandidates.detectedAt))
        .limit(limit);
      let persisted = 0;
      for (const row of candidates) {
        const existing = await this.db.select({ outcomeId: schema.scannerCandidateOutcomes.outcomeId })
          .from(schema.scannerCandidateOutcomes)
          .where(eq(schema.scannerCandidateOutcomes.candidateId, row.candidateId))
          .limit(1);
        if (existing.length > 0) continue;
        const detectedAtMs = row.detectedAt.getTime();
        const symbol = row.pair.replace(/[^A-Z]/gi, '').toUpperCase();
        const bars = await this.db.select().from(schema.historicalCandlesDurable)
          .where(and(
            eq(schema.historicalCandlesDurable.symbol, symbol),
            gt(schema.historicalCandlesDurable.timestampMs, detectedAtMs),
            lte(schema.historicalCandlesDurable.timestampMs, detectedAtMs + 24 * 60 * 60_000)
          ))
          .orderBy(asc(schema.historicalCandlesDurable.timestampMs))
          .limit(COUNTERFACTUAL_MAX_FIVE_MINUTE_BARS);
        const pairBars = bars;
        const outcome = evaluateScannerCandidateCounterfactual(
          row.payload as unknown as OpportunityCandidate,
          pairBars.map((bar) => ({
            open: Number(bar.openPrice),
            high: Number(bar.highPrice),
            low: Number(bar.lowPrice),
            close: Number(bar.closePrice),
          }))
        );
        if (!outcome) continue;
        const resolvedBarIndex = Math.max(0, outcome.holdingMinutes / 5 - 1);
        const outcomeKnownAt = new Date(pairBars[resolvedBarIndex]?.timestampMs ?? Date.now());
        const inserted = await this.db.insert(schema.scannerCandidateOutcomes).values({
          outcomeId: randomUUID(),
          candidateId: row.candidateId,
          outcomeType: outcome.outcomeType,
          source: row.source,
          label: outcome.label,
          netReturnR: outcome.netReturnR,
          maximumFavorableExcursionR: outcome.maximumFavorableExcursionR,
          maximumAdverseExcursionR: outcome.maximumAdverseExcursionR,
          holdingMinutes: outcome.holdingMinutes,
          targetBeforeStop: outcome.targetBeforeStop,
          stopBeforeTarget: outcome.stopBeforeTarget,
          labelDefinitionVersion: outcome.labelDefinitionVersion,
          executionModelVersion: outcome.executionModelVersion,
          outcomeKnownAt,
          payload: JSON.parse(JSON.stringify(outcome)) as Readonly<Record<string, unknown>>,
        }).onConflictDoNothing().returning({ outcomeId: schema.scannerCandidateOutcomes.outcomeId });
        persisted += inserted.length;
      }
      return persisted;
    } finally {
      this.running = false;
    }
  }
}