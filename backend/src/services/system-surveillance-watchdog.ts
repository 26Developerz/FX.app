import dashboard from './dashboard.js';
import type {
  PreAuthCacheManager,
  PreAuthMonitoringWindow,
} from './pre-auth-cache-manager.js';
import {
  getPreviewIntentStreamLength,
  trimPreviewIntentStream,
} from './redis-context-service.js';

export interface SurveillanceSnapshot extends PreAuthMonitoringWindow {
  streamLength: number;
  sampledAt: string;
  streamMitigationActive: boolean;
}

const LATENCY_CEILING_NS = 1_000_000;
const GC_PAUSE_CEILING_MS = 50;
const STREAM_ALERT_LENGTH = 800;
const STREAM_HARD_LENGTH = 1_000;
const STREAM_RECOVERY_LENGTH = 500;
const STREAM_TRIM_LENGTH = 500;
const STREAM_MITIGATION_COOLDOWN_MS = 120_000;

export class SystemSurveillanceWatchdog {
  private intervalId: NodeJS.Timeout | null = null;
  private evaluationInFlight = false;
  private streamMitigationActive = false;
  private lastStreamMitigationAt = 0;
  private latestSnapshot: SurveillanceSnapshot = {
    lastEvaluationTimeNs: 0,
    maxEvaluationTimeNs: 0,
    totalPreviewsProcessed: 0,
    batchSyncSuccessCount: 0,
    batchSyncErrorCount: 0,
    gcPauseTimeMs: 0,
    streamLength: 0,
    sampledAt: new Date(0).toISOString(),
    streamMitigationActive: false,
  };

  constructor(
    private readonly manager: PreAuthCacheManager,
    private readonly evaluationIntervalMs = 5_000
  ) {}

  start(): void {
    if (this.intervalId) return;
    this.intervalId = setInterval(() => void this.evaluate(), this.evaluationIntervalMs);
    this.intervalId.unref();
  }

  stop(): void {
    if (this.intervalId) clearInterval(this.intervalId);
    this.intervalId = null;
  }

  getSnapshot(): SurveillanceSnapshot {
    return { ...this.latestSnapshot };
  }

  async evaluate(now = Date.now()): Promise<SurveillanceSnapshot> {
    if (this.evaluationInFlight) return this.getSnapshot();
    this.evaluationInFlight = true;
    const metrics = this.manager.consumeMonitoringWindow();
    let streamLength = this.latestSnapshot.streamLength;
    try {
      streamLength = await getPreviewIntentStreamLength();
      await this.evaluateStreamHysteresis(streamLength, now);
    } catch (error) {
      dashboard.logExecution(
        `[Telemetry Critical] Stream surveillance failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'ERROR'
      );
    } finally {
      this.evaluationInFlight = false;
    }

    if (metrics.maxEvaluationTimeNs > LATENCY_CEILING_NS) {
      dashboard.logExecution(
        `[Alert Time Drift] Pre-auth peak ${(metrics.maxEvaluationTimeNs / 1_000_000).toFixed(3)}ms; ` +
        `total previews ${metrics.totalPreviewsProcessed}; GC ${metrics.gcPauseTimeMs.toFixed(1)}ms.`,
        'ALERT'
      );
    }
    if (metrics.gcPauseTimeMs > GC_PAUSE_CEILING_MS) {
      dashboard.logExecution(
        `[Alert Latency Risk] GC pauses consumed ${metrics.gcPauseTimeMs.toFixed(1)}ms in the monitoring window.`,
        'ALERT'
      );
    }
    if (metrics.batchSyncErrorCount > 0 && metrics.batchSyncSuccessCount === 0) {
      this.manager.forceClosed();
      dashboard.logExecution(
        `[Alert Heartbeat Critical] Pre-auth batch sync failed ${metrics.batchSyncErrorCount} times with no successful frame; clearance revoked.`,
        'ERROR'
      );
    }

    this.latestSnapshot = {
      ...metrics,
      streamLength,
      sampledAt: new Date(now).toISOString(),
      streamMitigationActive: this.streamMitigationActive,
    };
    return this.getSnapshot();
  }

  private async evaluateStreamHysteresis(streamLength: number, now: number): Promise<void> {
    if (this.streamMitigationActive && streamLength <= STREAM_RECOVERY_LENGTH) {
      this.streamMitigationActive = false;
      dashboard.logExecution(
        `[Watchdog Recovery] Preview intent stream normalized at ${streamLength} entries.`,
        'SUCCESS'
      );
      return;
    }
    if (streamLength >= STREAM_ALERT_LENGTH) {
      dashboard.logExecution(
        `[Alert Stream Regulation] Preview intent backlog ${streamLength}/${STREAM_HARD_LENGTH}.`,
        'ALERT'
      );
    }
    if (
      streamLength < STREAM_HARD_LENGTH ||
      (
        this.lastStreamMitigationAt > 0 &&
        now - this.lastStreamMitigationAt < STREAM_MITIGATION_COOLDOWN_MS
      )
    ) return;

    this.streamMitigationActive = true;
    this.lastStreamMitigationAt = now;
    const removed = await trimPreviewIntentStream(STREAM_TRIM_LENGTH);
    dashboard.logExecution(
      `[Watchdog Enforcement] Trimmed ${removed} stale preview intents at the bounded stream ceiling.`,
      'WARN'
    );
  }
}
