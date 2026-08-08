import { describe, expect, test } from 'bun:test';
import {
  assessMarketContinuity,
  assertCurrentCandidateGeneration,
  recoveryCheckpointHash,
  recoveryActionAllowed,
  verifyTrustedCheckpoint,
  type CandidateRecoveryProvenance,
  type SecureRuntimeContext,
} from '../src/services/recovery-integrity';

const candidate: CandidateRecoveryProvenance = {
  deploymentId: 'deployment-42',
  securityGeneration: 7,
  marketGeneration: 19,
  memoryGeneration: 4,
  featureVersion: 'features-2',
  detectedAtMs: 1_000,
  expiresAtMs: 2_000,
};

const runtime: SecureRuntimeContext = {
  environment: 'LIVE',
  liveAuthority: 0.63,
  intelligenceHealth: 'HEALTHY',
  securityIntegrity: 'TRUSTED',
  releaseAuthorized: true,
  deploymentId: 'deployment-42',
  securityGeneration: 7,
  marketGeneration: 19,
  memoryGeneration: 4,
  featureVersion: 'features-2',
};

describe('recovery integrity', () => {
  test('accepts only an unexpired candidate from the current durable generations', () => {
    expect(() => assertCurrentCandidateGeneration(candidate, runtime, 1_500)).not.toThrow();
    expect(() => assertCurrentCandidateGeneration(
      { ...candidate, deploymentId: 'deployment-41' }, runtime, 1_500
    )).toThrow('STALE_DEPLOYMENT_CANDIDATE');
    expect(() => assertCurrentCandidateGeneration(
      { ...candidate, securityGeneration: 6 }, runtime, 1_500
    )).toThrow('STALE_SECURITY_GENERATION');
    expect(() => assertCurrentCandidateGeneration(
      { ...candidate, marketGeneration: 18 }, runtime, 1_500
    )).toThrow('STALE_CANDIDATE_GENERATION');
    expect(() => assertCurrentCandidateGeneration(candidate, runtime, 2_000))
      .toThrow('CANDIDATE_EXPIRED');
  });

  test('blocks new entry without changing strategy authority or protective actions', () => {
    const quarantined = {
      ...runtime,
      securityIntegrity: 'QUARANTINED' as const,
      releaseAuthorized: false,
    };
    expect(quarantined.liveAuthority).toBe(0.63);
    expect(recoveryActionAllowed('ENTRY', quarantined)).toBe(false);
    expect(recoveryActionAllowed('TIGHTEN', quarantined)).toBe(true);
    expect(recoveryActionAllowed('CANCEL', quarantined)).toBe(true);
    expect(recoveryActionAllowed('CLOSE', quarantined)).toBe(true);
    expect(recoveryActionAllowed('RECONCILE', quarantined)).toBe(true);
  });

  test('treats memory interruption as uncertainty but blocks discontinuous market state', () => {
    expect(recoveryActionAllowed('ENTRY', {
      ...runtime,
      intelligenceHealth: 'MEMORY_INTERRUPTED',
    })).toBe(true);
    expect(recoveryActionAllowed('ENTRY', {
      ...runtime,
      intelligenceHealth: 'MARKET_DATA_INTERRUPTED',
    })).toBe(false);
    expect(recoveryActionAllowed('ENTRY', {
      ...runtime,
      intelligenceHealth: 'STATE_REBUILDING',
    })).toBe(false);
    expect(recoveryActionAllowed('ENTRY', {
      ...runtime,
      intelligenceHealth: 'RECONCILING',
    })).toBe(false);
  });

  test('detects exact missing market intervals without inventing bars', () => {
    expect(assessMarketContinuity(0, 300_000, 300_000)).toEqual({
      continuous: true,
      missingBars: 0,
    });
    expect(assessMarketContinuity(0, 1_500_000, 300_000)).toEqual({
      continuous: false,
      missingFromMs: 300_000,
      restoredAtMs: 1_500_000,
      missingBars: 4,
    });
  });

  test('requires an intact hash chain and external signature before trust', async () => {
    const content = {
      checkpointId: 'checkpoint-2', createdAtMs: 2, previousCheckpointHash: 'previous',
      strategyVersion: 'strategy-1', featureVersion: 'features-2', embeddingVersion: 'embedding-1',
      lastMarketSequence: '10', lastCandidateSequence: '9', lastOutcomeSequence: '8',
      lastChromaSequence: '8', postgresSnapshotHash: 'postgres', marketManifestHash: 'market',
      memoryCatalogHash: 'memory',
    };
    const checkpoint = {
      ...content,
      checkpointHash: recoveryCheckpointHash(content),
      kmsSignature: 'external-signature',
    };
    expect(await verifyTrustedCheckpoint(
      checkpoint, 'previous', (digest, signature) =>
        digest === checkpoint.checkpointHash && signature === 'external-signature'
    )).toBe(true);
    expect(await verifyTrustedCheckpoint(checkpoint, 'wrong-chain', () => true)).toBe(false);
    expect(await verifyTrustedCheckpoint(
      { ...checkpoint, lastOutcomeSequence: '999' }, 'previous', () => true
    )).toBe(false);
    expect(await verifyTrustedCheckpoint(checkpoint, 'previous', () => false)).toBe(false);
  });
});