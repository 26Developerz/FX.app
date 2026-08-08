import { randomUUID } from 'node:crypto';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import dashboard from './dashboard.js';
import {
  AtomicPolicyCache,
  hashPolicy,
  type LearnedSetupPolicy,
  type OperatorPolicyEnvelope,
  type PolicyEnvironment,
  type PolicyStatus,
  type PolicyValidation,
  type PublishedPolicy,
} from './adaptive-policy-engine.js';

function payload(value: unknown): Readonly<Record<string, unknown>> {
  return JSON.parse(JSON.stringify(value)) as Readonly<Record<string, unknown>>;
}

export class AdaptivePolicyStore {
  constructor(private readonly db: App['db']) {}

  async saveEnvelope(envelope: OperatorPolicyEnvelope): Promise<void> {
    await this.db.insert(schema.adaptivePolicyEnvelopes).values({
      envelopeVersion: envelope.envelopeVersion,
      payload: payload(envelope),
    }).onConflictDoNothing();
  }

  async savePolicy(policy: LearnedSetupPolicy, envelopeVersion: string): Promise<void> {
    await this.db.insert(schema.adaptivePolicies).values({
      policyId: policy.policyId,
      parentPolicyId: policy.parentPolicyId,
      envelopeVersion,
      setupType: policy.setupType,
      pairGroup: policy.pairGroup,
      status: policy.status,
      policyHash: hashPolicy(policy),
      payload: payload(policy),
    }).onConflictDoNothing();
  }

  async saveExperiment(input: {
    championPolicyId: string;
    challengerPolicyId: string;
    validation: PolicyValidation;
    evidenceWindowStart: string;
    evidenceWindowEnd: string;
  }): Promise<string> {
    const experimentId = randomUUID();
    await this.db.insert(schema.adaptivePolicyExperiments).values({
      experimentId,
      championPolicyId: input.championPolicyId,
      challengerPolicyId: input.challengerPolicyId,
      evidenceWindowStart: new Date(input.evidenceWindowStart),
      evidenceWindowEnd: new Date(input.evidenceWindowEnd),
      validationPayload: payload(input.validation),
    });
    return experimentId;
  }

  async appendPromotion(input: {
    policyId: string;
    replacedPolicyId?: string;
    environment: PolicyEnvironment;
    action: 'PROMOTE' | 'ROLLBACK' | 'SUSPEND';
    fromStatus: PolicyStatus;
    toStatus: PolicyStatus;
    reason: string;
    validation: PolicyValidation;
    occurredAt?: Date;
  }): Promise<string> {
    const promotionId = randomUUID();
    await this.db.insert(schema.adaptivePolicyPromotions).values({
      promotionId,
      policyId: input.policyId,
      replacedPolicyId: input.replacedPolicyId,
      environment: input.environment,
      action: input.action,
      fromStatus: input.fromStatus,
      toStatus: input.toStatus,
      reason: input.reason,
      validationHash: hashPolicy(input.validation),
      occurredAt: input.occurredAt ?? new Date(),
    });
    return promotionId;
  }

  async savePublication(policy: PublishedPolicy): Promise<string> {
    const publicationId = randomUUID();
    await this.db.insert(schema.publishedAdaptivePolicies).values({
      publicationId,
      policyId: policy.policyId,
      policyHash: policy.policyHash,
      signature: policy.signature,
      environment: policy.environment,
      envelopeVersion: policy.envelopeVersion,
      effectiveAt: new Date(policy.effectiveAt),
      expiresAt: policy.expiresAt ? new Date(policy.expiresAt) : undefined,
      payload: payload(policy),
    });
    return publicationId;
  }
}

export class AdaptivePolicySynchronizer {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly cache: AtomicPolicyCache,
    private readonly load: () => Promise<PublishedPolicy | null>,
    private readonly verifySignature: (policy: PublishedPolicy) => boolean,
    private readonly intervalMs = 30_000
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.refresh().catch((error) => {
      dashboard.logExecution(
        `[Adaptive Policy] Synchronization failed: ${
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

  async refresh(now = new Date()): Promise<boolean> {
    const policy = await this.load();
    return policy ? this.cache.publish(policy, this.verifySignature, now) : false;
  }
}