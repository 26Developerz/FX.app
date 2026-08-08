import { afterEach, describe, expect, test } from 'bun:test';
import { createServer, type Server } from 'node:net';
import type { StrategyAdvisorDecision } from '../src/services/high-activity-strategy-advisor';
import { PreAuthCacheManager } from '../src/services/pre-auth-cache-manager';
import type { ChromaPreAuthRecord } from '../src/services/redis-context-service';
import { SystemSurveillanceWatchdog } from '../src/services/system-surveillance-watchdog';

let server: Server | null = null;

afterEach(async () => {
  delete process.env.REDIS_URL;
  if (server) {
    await new Promise<void>((resolve, reject) =>
      server!.close((error) => error ? reject(error) : resolve())
    );
    server = null;
  }
});

const decision: StrategyAdvisorDecision = {
  status: 'APPROVED',
  pair: 'EUR/USD',
  direction: 'LONG_ONLY',
  regime: 'REGIME:BULLISH_CONTINUATION_STRONG',
  signature: 'shape',
  patternDocumentId: 'pattern-1',
  matchesCount: 1,
  trainedSampleSize: 1,
  historicalStopOutRate: 0,
  historicalWinRate: 1,
  historicalAveragePips: 10,
};

const authorizedRecord: ChromaPreAuthRecord = {
  pair: 'EUR/USD',
  isAuthorized: true,
  calculatedBias: 'BUY',
  maxAllowedSpreadPips: 2,
  heartbeat: 10_000,
  sourceObservedAt: 9_000,
  structuralDocumentId: 'structure-1',
  decision,
};

describe('SystemSurveillanceWatchdog', () => {
  test('fails closed on sync collapse and trims a saturated bounded stream', async () => {
    const commands: string[] = [];
    let streamLength = 1_000;
    server = createServer((socket) => {
      socket.on('data', (buffer) => {
        const command = buffer.toString('utf8');
        commands.push(command);
        if (command.includes('\r\nXLEN\r\n')) {
          socket.end(`:${streamLength}\r\n`);
          return;
        }
        if (command.includes('\r\nXTRIM\r\n')) {
          streamLength = 500;
          socket.end(':500\r\n');
          return;
        }
        socket.end('-ERR unsupported\r\n');
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Redis test port');
    process.env.REDIS_URL = `redis://127.0.0.1:${address.port}`;

    const manager = new PreAuthCacheManager();
    manager.setForTesting(authorizedRecord);
    manager.metricBatchSyncErrorCount = 2;
    manager.metricMaxEvaluationTimeNs = 1_500_000;
    manager.metricGcPauseTimeMs = 55;
    const watchdog = new SystemSurveillanceWatchdog(manager);

    const saturated = await watchdog.evaluate(20_000);
    expect(saturated.streamLength).toBe(1_000);
    expect(saturated.streamMitigationActive).toBe(true);
    expect(commands.some((command) => command.includes('\r\nXTRIM\r\n'))).toBe(true);
    expect(manager.getSecurityClearance('EURUSD', 'BUY', 1, 10_000)).toEqual({
      safe: false,
      reason: 'SYMBOL_NOT_PROVISIONED_IN_CACHE',
    });

    const recovered = await watchdog.evaluate(20_001);
    expect(recovered.streamLength).toBe(500);
    expect(recovered.streamMitigationActive).toBe(false);
  });
});