import { DEFAULT_INSTRUMENTS } from '../config/trading-instruments.js';
import { PerformanceObserver } from 'node:perf_hooks';
import {
  getChromaPreAuthRecords,
  type ChromaPreAuthRecord,
} from './redis-context-service.js';

export type PreAuthReason =
  | 'SYMBOL_NOT_PROVISIONED_IN_CACHE'
  | 'CHROMA_PRE_AUTH_STATE_STALE'
  | 'CHROMA_REGIME_VETO_ACTIVE'
  | 'STRATEGY_DIRECTION_CONFLICTS_WITH_CHROMA'
  | 'MARKET_SPREAD_EXCEEDS_CHROMA_LIMIT';

export type PreAuthClearance =
  | { safe: true; state: ChromaPreAuthRecord }
  | { safe: false; reason: PreAuthReason };

export interface PreAuthMonitoringWindow {
  lastEvaluationTimeNs: number;
  maxEvaluationTimeNs: number;
  totalPreviewsProcessed: number;
  batchSyncSuccessCount: number;
  batchSyncErrorCount: number;
  gcPauseTimeMs: number;
}

export class PreAuthCacheManager {
  public metricLastEvaluationTimeNs = 0;
  public metricMaxEvaluationTimeNs = 0;
  public metricTotalPreviewsProcessed = 0;
  public metricBatchSyncSuccessCount = 0;
  public metricBatchSyncErrorCount = 0;
  public metricGcPauseTimeMs = 0;

  private intervalId: NodeJS.Timeout | null = null;
  private refreshInFlight = false;
  private activeCache = new Map<string, ChromaPreAuthRecord>();
  private gcPerformanceObserver: PerformanceObserver | null = null;

  constructor(
    private readonly staleThresholdMs = 2_000,
    private readonly refreshIntervalMs = 10
  ) {}

  async start(): Promise<void> {
    if (this.intervalId) return;
    this.initGcTracking();
    await this.syncCacheBatch();
    this.intervalId = setInterval(() => void this.syncCacheBatch(), this.refreshIntervalMs);
    this.intervalId.unref();
  }

  stop(): void {
    if (this.intervalId) clearInterval(this.intervalId);
    this.intervalId = null;
    this.activeCache = new Map();
    this.gcPerformanceObserver?.disconnect();
    this.gcPerformanceObserver = null;
  }

  getSecurityClearance(
    pair: string,
    action: 'BUY' | 'SELL',
    currentSpreadPips: number,
    now = Date.now()
  ): PreAuthClearance {
    const startNs = process.hrtime.bigint();
    const state = this.activeCache.get(this.normalizePair(pair));
    if (!state) return this.profileExecutionSample(
      startNs,
      { safe: false, reason: 'SYMBOL_NOT_PROVISIONED_IN_CACHE' }
    );
    if (now - state.heartbeat > this.staleThresholdMs) {
      return this.profileExecutionSample(
        startNs,
        { safe: false, reason: 'CHROMA_PRE_AUTH_STATE_STALE' }
      );
    }
    if (!state.isAuthorized || !state.decision) {
      return this.profileExecutionSample(
        startNs,
        { safe: false, reason: 'CHROMA_REGIME_VETO_ACTIVE' }
      );
    }
    if (state.calculatedBias !== 'NONE' && state.calculatedBias !== action) {
      return this.profileExecutionSample(
        startNs,
        { safe: false, reason: 'STRATEGY_DIRECTION_CONFLICTS_WITH_CHROMA' }
      );
    }
    if (
      !Number.isFinite(currentSpreadPips) ||
      currentSpreadPips < 0 ||
      currentSpreadPips > state.maxAllowedSpreadPips
    ) {
      return this.profileExecutionSample(
        startNs,
        { safe: false, reason: 'MARKET_SPREAD_EXCEEDS_CHROMA_LIMIT' }
      );
    }
    return this.profileExecutionSample(startNs, { safe: true, state });
  }

  consumeMonitoringWindow(): PreAuthMonitoringWindow {
    const window = {
      lastEvaluationTimeNs: this.metricLastEvaluationTimeNs,
      maxEvaluationTimeNs: this.metricMaxEvaluationTimeNs,
      totalPreviewsProcessed: this.metricTotalPreviewsProcessed,
      batchSyncSuccessCount: this.metricBatchSyncSuccessCount,
      batchSyncErrorCount: this.metricBatchSyncErrorCount,
      gcPauseTimeMs: this.metricGcPauseTimeMs,
    };
    this.metricMaxEvaluationTimeNs = 0;
    this.metricBatchSyncSuccessCount = 0;
    this.metricBatchSyncErrorCount = 0;
    this.metricGcPauseTimeMs = 0;
    return window;
  }

  forceClosed(): void {
    this.activeCache = new Map();
  }

  setForTesting(record: ChromaPreAuthRecord): void {
    this.activeCache.set(this.normalizePair(record.pair), record);
  }

  private async syncCacheBatch(): Promise<void> {
    if (this.refreshInFlight) return;
    this.refreshInFlight = true;
    try {
      const records = await getChromaPreAuthRecords(DEFAULT_INSTRUMENTS, 500);
      this.activeCache = new Map(
        records.map((record) => [this.normalizePair(record.pair), record])
      );
      this.metricBatchSyncSuccessCount += 1;
    } catch {
      this.forceClosed();
      this.metricBatchSyncErrorCount += 1;
    } finally {
      this.refreshInFlight = false;
    }
  }

  private normalizePair(pair: string): string {
    return pair.trim().toUpperCase().replace(/[^A-Z]/g, '');
  }

  private initGcTracking(): void {
    if (this.gcPerformanceObserver) return;
    try {
      this.gcPerformanceObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) this.metricGcPauseTimeMs += entry.duration;
      });
      this.gcPerformanceObserver.observe({ entryTypes: ['gc'] });
    } catch {
      this.gcPerformanceObserver = null;
    }
  }

  private profileExecutionSample(
    startNs: bigint,
    result: PreAuthClearance
  ): PreAuthClearance {
    const durationNs = Number(process.hrtime.bigint() - startNs);
    this.metricLastEvaluationTimeNs = durationNs;
    this.metricTotalPreviewsProcessed += 1;
    if (durationNs > this.metricMaxEvaluationTimeNs) {
      this.metricMaxEvaluationTimeNs = durationNs;
    }
    return result;
  }
}