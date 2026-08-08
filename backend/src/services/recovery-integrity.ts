import { createHash } from 'node:crypto';

export type IntelligenceHealth =
  | 'HEALTHY'
  | 'MARKET_DATA_INTERRUPTED'
  | 'MEMORY_INTERRUPTED'
  | 'STATE_REBUILDING'
  | 'RECONCILING'
  | 'DEGRADED';

export type SecurityIntegrityState =
  | 'TRUSTED'
  | 'SUSPECTED'
  | 'QUARANTINED'
  | 'REBUILDING'
  | 'VERIFYING';

export interface RecoveryGenerationContext {
  deploymentId: string;
  securityGeneration: number;
  marketGeneration: number;
  memoryGeneration: number;
  featureVersion: string;
}

export interface CandidateRecoveryProvenance extends RecoveryGenerationContext {
  detectedAtMs: number;
  expiresAtMs: number;
}

export interface SecureRuntimeContext extends RecoveryGenerationContext {
  environment: 'BACKTEST' | 'LIVE';
  liveAuthority: number;
  intelligenceHealth: IntelligenceHealth;
  securityIntegrity: SecurityIntegrityState;
  releaseAuthorized: boolean;
}

export type RecoverySensitiveAction =
  | 'ENTRY'
  | 'TIGHTEN'
  | 'CANCEL'
  | 'CLOSE'
  | 'RECONCILE';

export interface MarketContinuityAssessment {
  continuous: boolean;
  missingFromMs?: number;
  restoredAtMs?: number;
  missingBars: number;
}

export interface TrustedCheckpointContent {
  checkpointId: string;
  createdAtMs: number;
  previousCheckpointHash: string | null;
  strategyVersion: string;
  featureVersion: string;
  embeddingVersion: string;
  lastMarketSequence: string;
  lastCandidateSequence: string;
  lastOutcomeSequence: string;
  lastChromaSequence: string;
  postgresSnapshotHash: string;
  marketManifestHash: string;
  memoryCatalogHash: string;
}

export interface TrustedCheckpoint extends TrustedCheckpointContent {
  checkpointHash: string;
  kmsSignature: string;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function recoveryCheckpointHash(checkpoint: TrustedCheckpointContent): string {
  return createHash('sha256').update(canonicalJson(checkpoint)).digest('hex');
}

export async function verifyTrustedCheckpoint(
  checkpoint: TrustedCheckpoint,
  expectedPreviousHash: string | null,
  verifyExternalSignature: (digestHex: string, signature: string) => boolean | Promise<boolean>
): Promise<boolean> {
  if (!checkpoint.kmsSignature || checkpoint.previousCheckpointHash !== expectedPreviousHash) {
    return false;
  }
  const { checkpointHash, kmsSignature, ...content } = checkpoint;
  const calculatedHash = recoveryCheckpointHash(content);
  if (calculatedHash !== checkpointHash) return false;
  return verifyExternalSignature(checkpointHash, kmsSignature);
}

export function assessMarketContinuity(
  previousMs: number,
  currentMs: number,
  expectedIntervalMs: number
): MarketContinuityAssessment {
  if (
    !Number.isSafeInteger(previousMs) ||
    !Number.isSafeInteger(currentMs) ||
    !Number.isSafeInteger(expectedIntervalMs) ||
    previousMs < 0 ||
    currentMs <= previousMs ||
    expectedIntervalMs <= 0
  ) {
    throw new Error('INVALID_MARKET_CONTINUITY_INPUT');
  }
  if (currentMs - previousMs <= expectedIntervalMs * 1.5) {
    return Object.freeze({ continuous: true, missingBars: 0 });
  }
  const missingBars = Math.max(1, Math.ceil((currentMs - previousMs) / expectedIntervalMs) - 1);
  return Object.freeze({
    continuous: false,
    missingFromMs: previousMs + expectedIntervalMs,
    restoredAtMs: currentMs,
    missingBars,
  });
}

export function assertCurrentCandidateGeneration(
  candidate: CandidateRecoveryProvenance,
  runtime: SecureRuntimeContext,
  nowMs = Date.now()
): void {
  if (candidate.deploymentId !== runtime.deploymentId) {
    throw new Error('STALE_DEPLOYMENT_CANDIDATE');
  }
  if (candidate.securityGeneration !== runtime.securityGeneration) {
    throw new Error('STALE_SECURITY_GENERATION');
  }
  if (candidate.marketGeneration !== runtime.marketGeneration) {
    throw new Error('STALE_CANDIDATE_GENERATION');
  }
  if (candidate.featureVersion !== runtime.featureVersion) {
    throw new Error('STALE_FEATURE_VERSION');
  }
  if (candidate.expiresAtMs <= nowMs) {
    throw new Error('CANDIDATE_EXPIRED');
  }
}

export function recoveryActionAllowed(
  action: RecoverySensitiveAction,
  runtime: SecureRuntimeContext
): boolean {
  if (action !== 'ENTRY') return true;
  return (
    runtime.releaseAuthorized &&
    runtime.securityIntegrity === 'TRUSTED' &&
    runtime.intelligenceHealth !== 'MARKET_DATA_INTERRUPTED' &&
    runtime.intelligenceHealth !== 'STATE_REBUILDING' &&
    runtime.intelligenceHealth !== 'RECONCILING'
  );
}