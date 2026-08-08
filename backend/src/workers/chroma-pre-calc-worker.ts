import { fileURLToPath } from 'node:url';
import { DEFAULT_INSTRUMENTS } from '../config/trading-instruments.js';
import { loadScriptEnvironment } from '../config/load-script-environment.js';
import { ChromaMemoryHub } from '../services/chroma-memory-hub.js';
import dashboard from '../services/dashboard.js';
import { HighActivityStrategyAdvisor } from '../services/high-activity-strategy-advisor.js';
import {
  getChromaPatternSnapshots,
  storeChromaPreAuthRecord,
  type ChromaPatternSnapshot,
  type ChromaPreAuthRecord,
} from '../services/redis-context-service.js';
import { StructuralMemoryAdvisor } from '../services/structural-memory-advisor.js';

const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_MAX_SPREAD_PIPS = 2;

export class ChromaPreCalcWorker {
  private readonly memory = new ChromaMemoryHub();
  private readonly strategyAdvisor = new HighActivityStrategyAdvisor(this.memory);
  private readonly structuralAdvisor = new StructuralMemoryAdvisor(this.memory);
  private readonly lastRecords = new Map<string, ChromaPreAuthRecord>();
  private running = false;

  constructor(
    private readonly pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    private readonly maxAllowedSpreadPips = configuredMaxSpreadPips()
  ) {}

  async runOnce(now = Date.now()): Promise<number> {
    if (!this.memory.enabled) {
      throw new Error('CHROMA_URL must be configured for the pre-authorization worker');
    }
    const snapshots = await getChromaPatternSnapshots(DEFAULT_INSTRUMENTS);
    await Promise.all(snapshots.map((snapshot) => this.processSnapshot(snapshot, now)));
    return snapshots.length;
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.memory.initCollections();
    dashboard.logExecution(
      '[Production Launch] ChromaDB pre-authorization worker active ahead of BACKTEST previews.',
      'SUCCESS'
    );
    while (this.running) {
      try {
        await this.runOnce();
      } catch (error) {
        dashboard.logExecution(
          `[Pre-Auth Alert] ${error instanceof Error ? error.message : String(error)}`,
          'ERROR'
        );
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }
  }

  stop(): void {
    this.running = false;
  }

  private async processSnapshot(snapshot: ChromaPatternSnapshot, now: number): Promise<void> {
    const previous = this.lastRecords.get(snapshot.pair);
    if (previous?.sourceObservedAt === snapshot.observedAt) {
      const refreshed = { ...previous, heartbeat: now };
      if (await storeChromaPreAuthRecord(refreshed)) this.lastRecords.set(snapshot.pair, refreshed);
      return;
    }

    let record: ChromaPreAuthRecord;
    try {
      const structure = await this.structuralAdvisor.analyze(
        snapshot.pair,
        snapshot.fiveMinuteCandles
      );
      const decision = await this.strategyAdvisor.evaluate({
        pair: snapshot.pair,
        oneHourCloses: snapshot.oneHourCloses,
        fiveMinuteCloses: snapshot.fiveMinuteCandles.map((candle) => candle.close),
        rawCandles: snapshot.fiveMinuteCandles.slice(-10),
      });
      const isAuthorized =
        (decision.status === 'APPROVED' || decision.status === 'APPROVED_WITHOUT_HISTORY') &&
        structure.regime !== 'INSUFFICIENT_DEPTH' &&
        structure.regime !== 'INVALID_OHLC_DATA' &&
        structure.actionBias !== 'ABORT_AND_PROTECT' &&
        structure.sizeScale > 0;
      record = {
        pair: snapshot.pair,
        isAuthorized,
        calculatedBias: decision.direction === 'LONG_ONLY'
          ? 'BUY'
          : decision.direction === 'SHORT_ONLY'
            ? 'SELL'
            : 'NONE',
        maxAllowedSpreadPips: this.maxAllowedSpreadPips,
        heartbeat: now,
        sourceObservedAt: snapshot.observedAt,
        structuralDocumentId: structure.chromaDocumentId,
        decision,
      };
    } catch (error) {
      record = {
        pair: snapshot.pair,
        isAuthorized: false,
        calculatedBias: 'NONE',
        maxAllowedSpreadPips: this.maxAllowedSpreadPips,
        heartbeat: now,
        sourceObservedAt: snapshot.observedAt,
        structuralDocumentId: null,
        decision: null,
      };
      dashboard.logExecution(
        `[Pre-Auth Alert] Chroma analysis failed for ${snapshot.pair}: ${
          error instanceof Error ? error.message : String(error)
        }; clearance revoked.`,
        'ALERT'
      );
    }
    if (await storeChromaPreAuthRecord(record)) this.lastRecords.set(snapshot.pair, record);
  }
}

function configuredMaxSpreadPips(): number {
  const value = Number(process.env.CHROMA_PRE_AUTH_MAX_SPREAD_PIPS || DEFAULT_MAX_SPREAD_PIPS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_SPREAD_PIPS;
}

async function startWorker(): Promise<void> {
  loadScriptEnvironment();
  const worker = new ChromaPreCalcWorker();
  process.once('SIGTERM', () => worker.stop());
  process.once('SIGINT', () => worker.stop());
  await worker.run();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startWorker().catch((error) => {
    dashboard.logExecution(
      `[Pre-Auth Fatal] ${error instanceof Error ? error.message : String(error)}`,
      'ERROR'
    );
    process.exitCode = 1;
  });
}
