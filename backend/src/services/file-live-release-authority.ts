import { readFile } from 'node:fs/promises';
import type { LiveReleaseAuthorization } from './unified-execution-pipeline.js';
import type { LiveReleaseAuthority } from './live-execution-coordinator.js';

function parseAuthorization(value: unknown): LiveReleaseAuthorization {
  if (!value || typeof value !== 'object') {
    throw new Error('LIVE release capability is malformed');
  }
  const input = value as Record<string, unknown>;
  if (
    input.source !== 'separate-secret-store' ||
    typeof input.issuedAtMs !== 'number' ||
    typeof input.expiresAtMs !== 'number' ||
    typeof input.deploymentHash !== 'string' || !input.deploymentHash.trim() ||
    typeof input.accountId !== 'string' || !input.accountId.trim()
  ) {
    throw new Error('LIVE release capability is malformed');
  }
  return Object.freeze({
    source: 'separate-secret-store',
    issuedAtMs: input.issuedAtMs,
    expiresAtMs: input.expiresAtMs,
    deploymentHash: input.deploymentHash,
    accountId: input.accountId,
  });
}

export class FileLiveReleaseAuthority implements LiveReleaseAuthority {
  constructor(private readonly capabilityPath: string | undefined) {}

  async getAuthorization(): Promise<LiveReleaseAuthorization | undefined> {
    if (!this.capabilityPath) return undefined;
    const content = await readFile(this.capabilityPath, 'utf8');
    return parseAuthorization(JSON.parse(content) as unknown);
  }
}