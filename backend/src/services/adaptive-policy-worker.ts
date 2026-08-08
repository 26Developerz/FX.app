import {
  evaluateEvidenceTimescales,
  generatePolicyChallenger,
  type CompletedPolicyEvidence,
  type LearnedSetupPolicy,
  type OperatorPolicyEnvelope,
  type PolicyValidation,
} from './adaptive-policy-engine.js';

export interface AdaptiveEvidenceSegment {
  champion: LearnedSetupPolicy;
  envelope: OperatorPolicyEnvelope;
  evidence: readonly CompletedPolicyEvidence[];
  evidenceWindowStart: string;
  evidenceWindowEnd: string;
}

export interface AdaptivePolicyWorkerDependencies {
  loadSegments(): Promise<readonly AdaptiveEvidenceSegment[]>;
  validateChronologically(input: {
    champion: LearnedSetupPolicy;
    challenger: LearnedSetupPolicy;
    evidence: readonly CompletedPolicyEvidence[];
  }): Promise<PolicyValidation>;
  saveChallenger(input: {
    challenger: LearnedSetupPolicy;
    envelope: OperatorPolicyEnvelope;
  }): Promise<void>;
  saveExperiment(input: {
    champion: LearnedSetupPolicy;
    challenger: LearnedSetupPolicy;
    validation: PolicyValidation;
  }): Promise<void>;
  publishValidated(input: {
    champion: LearnedSetupPolicy;
    challenger: LearnedSetupPolicy;
    validation: PolicyValidation;
  }): Promise<void>;
}

export class AdaptivePolicyWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly dependencies: AdaptivePolicyWorkerDependencies,
    private readonly intervalMs = 24 * 60 * 60 * 1_000
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runOnce().catch(() => {}), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      let generated = 0;
      for (const segment of await this.dependencies.loadSegments()) {
        const timescales = evaluateEvidenceTimescales(
          segment.evidence,
          new Date(segment.evidenceWindowEnd)
        );
        const challenger = generatePolicyChallenger({
          champion: segment.champion,
          evidence: timescales.lifetime,
          envelope: segment.envelope,
          evidenceWindowStart: segment.evidenceWindowStart,
          evidenceWindowEnd: segment.evidenceWindowEnd,
        });
        if (!challenger) continue;
        await this.dependencies.saveChallenger({ challenger, envelope: segment.envelope });
        const validation = await this.dependencies.validateChronologically({
          champion: segment.champion,
          challenger,
          evidence: segment.evidence,
        });
        await this.dependencies.saveExperiment({
          champion: segment.champion,
          challenger,
          validation,
        });
        if (
          validation.historicalValidationPassed &&
          !validation.operationalSafetyRegression &&
          validation.completedOutcomes >= segment.envelope.minimumOutcomesBeforePromotion
        ) {
          await this.dependencies.publishValidated({
            champion: segment.champion,
            challenger,
            validation,
          });
        }
        generated += 1;
      }
      return generated;
    } finally {
      this.running = false;
    }
  }
}