import { describe, expect, test } from 'bun:test';
import {
  AtomicPolicyCache,
  DEFAULT_OPERATOR_POLICY_ENVELOPE,
  assessConceptDrift,
  clampLearnedPolicy,
  createPublishedPolicy,
  evaluatePolicyEvidence,
  evaluateEvidenceTimescales,
  generatePolicyChallenger,
  signPolicyHash,
  validatePolicyPublication,
  verifyPublishedPolicyHmac,
  type EvidenceMetrics,
  type LearnedSetupPolicy,
  type PolicyValidation,
} from '../src/services/adaptive-policy-engine';
import { AdaptivePolicyWorker } from '../src/services/adaptive-policy-worker';

function policy(overrides: Partial<LearnedSetupPolicy> = {}): LearnedSetupPolicy {
  return {
    policyId: '11111111-1111-4111-8111-111111111111',
    setupType: 'BREAKOUT_PULLBACK',
    pairGroup: 'GLOBAL',
    detectionScore: 55,
    armingScore: 70,
    lockingScore: 80,
    scoreWeights: {
      trend: 0.2,
      structure: 0.25,
      pattern: 0.15,
      trigger: 0.15,
      volatility: 0.05,
      liquidity: 0.1,
      rewardRisk: 0.1,
    },
    chromaPolicy: {
      minimumSimilarity: 0.75,
      minimumEffectiveSamples: 20,
      reduceSizeStopOutProbability: 0.5,
      vetoStopOutProbability: 0.66,
      reduceSizeConfidence: 0.7,
      vetoConfidence: 0.8,
      minimumExpectedNetR: 0,
      maximumFalseVetoRate: 0.2,
      recentEvidenceWeight: 0.6,
      lifetimeEvidenceWeight: 0.4,
    },
    economics: { riskMultiplier: 1, stopMultiplier: 1, targetMultiplier: 1 },
    activation: 'ACTIVE',
    generatedFromEvidenceAt: '2026-08-01T00:00:00.000Z',
    evidenceWindowStart: '2026-01-01T00:00:00.000Z',
    evidenceWindowEnd: '2026-07-31T23:59:59.000Z',
    status: 'CHAMPION',
    ...overrides,
  };
}

function metrics(lower: number, upper: number): EvidenceMetrics {
  return {
    objective: {
      expectancy: 0.2,
      precision: 0.6,
      recall: 0.5,
      coverage: 0.5,
      correctVetoRate: 0.7,
      falseVetoRate: 0.1,
      maximumDrawdown: 0.2,
      costSensitivity: 0.1,
      policyTurnover: 0,
    },
    utility: (lower + upper) / 2,
    effectiveSampleSize: 60,
    utilityStandardError: (upper - lower) / 3.92,
    lowerUtilityBound: lower,
    upperUtilityBound: upper,
  };
}

describe('adaptive policy engine', () => {
  test('clamps economics and parent-relative changes inside operator authority', () => {
    const champion = policy();
    const learned = policy({
      policyId: '22222222-2222-4222-8222-222222222222',
      parentPolicyId: champion.policyId,
      detectionScore: 20,
      armingScore: 100,
      lockingScore: 100,
      economics: { riskMultiplier: 2, stopMultiplier: 4, targetMultiplier: 4 },
      scoreWeights: { ...champion.scoreWeights, trend: 0.9, structure: 0 },
      status: 'CHALLENGER',
    });
    const bounded = clampLearnedPolicy(learned, DEFAULT_OPERATOR_POLICY_ENVELOPE, champion);
    expect(bounded.detectionScore).toBe(53);
    expect(bounded.armingScore).toBe(72);
    expect(bounded.lockingScore).toBe(82);
    expect(bounded.economics.riskMultiplier).toBe(1);
    expect(bounded.economics.stopMultiplier).toBe(1.5);
    expect(bounded.economics.targetMultiplier).toBe(1.8);
    expect(Math.max(...Object.values(bounded.scoreWeights))).toBeLessThanOrEqual(0.25);
    expect(Object.values(bounded.scoreWeights).reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 7);
  });

  test('weights actual outcomes more heavily and refuses sparse challenger generation', () => {
    const evidence = evaluatePolicyEvidence([
      { candidateId: 'actual', outcomeKnownAt: '2026-08-01T00:00:00Z', netReturnR: 1, approved: true, vetoed: false, successful: true, actualOutcome: true, spreadPips: 1, maximumDrawdownContributionR: 0 },
      { candidateId: 'counterfactual', outcomeKnownAt: '2026-08-02T00:00:00Z', netReturnR: -1, approved: false, vetoed: true, successful: false, actualOutcome: false, spreadPips: 1, maximumDrawdownContributionR: 1 },
    ]);
    expect(evidence.objective.expectancy).toBeGreaterThan(0);
    expect(evidence.effectiveSampleSize).toBeLessThan(2);
    expect(generatePolicyChallenger({
      champion: policy(),
      evidence,
      envelope: DEFAULT_OPERATOR_POLICY_ENVELOPE,
      evidenceWindowStart: '2026-08-01T00:00:00Z',
      evidenceWindowEnd: '2026-08-02T00:00:00Z',
    })).toBeNull();
  });

  test('keeps policy evidence separate from live release authorization', () => {
    const champion = policy();
    const challenger = policy({
      policyId: '22222222-2222-4222-8222-222222222222',
      parentPolicyId: champion.policyId,
      status: 'CHALLENGER',
    });
    const validation: PolicyValidation = {
      completedOutcomes: 60,
      chronologicalFoldCount: 3,
      historicalValidationPassed: true,
      operationalSafetyRegression: false,
      championMetrics: metrics(0.1, 0.2),
      challengerMetrics: metrics(0.3, 0.4),
      evaluatedAt: '2026-08-06T00:00:00Z',
    };
    expect(validatePolicyPublication({
      policy: challenger,
      champion,
      validation,
      envelope: DEFAULT_OPERATOR_POLICY_ENVELOPE,
      targetEnvironment: 'BACKTEST',
    }).allowed).toBe(true);
    expect(validatePolicyPublication({
      policy: challenger,
      champion,
      validation,
      envelope: DEFAULT_OPERATOR_POLICY_ENVELOPE,
      validation: { ...validation, historicalValidationPassed: false },
      targetEnvironment: 'LIVE',
    }).reasons).toContain('HISTORICAL_VALIDATION_REQUIRED');
    expect(validatePolicyPublication({
      policy: challenger,
      champion,
      validation,
      envelope: DEFAULT_OPERATOR_POLICY_ENVELOPE,
      targetEnvironment: 'LIVE',
    }).reasons).toContain('LIVE_RELEASE_AUTHORIZATION_REQUIRED');
  });

  test('atomically publishes only hash-valid signed complete policies', () => {
    const cache = new AtomicPolicyCache();
    const published = createPublishedPolicy({
      environment: 'BACKTEST',
      envelopeVersion: DEFAULT_OPERATOR_POLICY_ENVELOPE.envelopeVersion,
      effectiveAt: '2026-08-01T00:00:00Z',
      setupPolicies: [policy()],
      sign: (policyHash) => signPolicyHash(policyHash, 'test-secret'),
    });
    const verify = (entry: typeof published) => verifyPublishedPolicyHmac(entry, 'test-secret');
    expect(cache.publish(published, verify, new Date('2026-08-06T00:00:00Z'))).toBe(true);
    expect(cache.resolve({ setupType: 'BREAKOUT_PULLBACK', pair: 'EUR/USD', pairGroup: 'GLOBAL' })?.policyId).toBe(policy().policyId);
    expect(cache.publish({ ...published, policyHash: 'sha256:invalid' }, verify, new Date('2026-08-06T00:00:00Z'))).toBe(false);
    expect(cache.publish({ ...published, environment: 'LIVE' }, verify, new Date('2026-08-06T00:00:00Z'))).toBe(false);
    expect(cache.getPublishedPolicy()?.policyId).toBe(published.policyId);
    expect(Object.isFrozen(cache.getPublishedPolicy()?.setupPolicies[0].economics)).toBe(true);
  });

  test('detects persistent recent deterioration without deleting lifetime evidence', () => {
    const older = Array.from({ length: 50 }, (_, index) => ({
      candidateId: `older-${index}`,
      outcomeKnownAt: '2026-05-01T00:00:00Z',
      netReturnR: 1,
      approved: true,
      vetoed: false,
      successful: true,
      actualOutcome: true,
      spreadPips: 1,
      maximumDrawdownContributionR: 0,
    }));
    const recent = Array.from({ length: 20 }, (_, index) => ({
      candidateId: `recent-${index}`,
      outcomeKnownAt: '2026-08-01T00:00:00Z',
      netReturnR: -1,
      approved: true,
      vetoed: false,
      successful: false,
      actualOutcome: true,
      spreadPips: 1,
      maximumDrawdownContributionR: 1,
    }));
    const timescales = evaluateEvidenceTimescales([...older, ...recent], new Date('2026-08-06T00:00:00Z'));
    expect(timescales.shortTerm.objective.expectancy).toBe(-1);
    expect(timescales.lifetime.effectiveSampleSize).toBe(70);
    expect(assessConceptDrift(timescales)).toBe('SUSPEND');
  });

  test('shadow worker stores experiments but blocks publication on safety regression', async () => {
    let saved = 0;
    let experiments = 0;
    let published = 0;
    const champion = policy();
    const completedEvidence = Array.from({ length: 60 }, (_, index) => ({
      candidateId: `candidate-${index}`,
      outcomeKnownAt: '2026-08-01T00:00:00Z',
      netReturnR: -0.2,
      approved: true,
      vetoed: false,
      successful: false,
      actualOutcome: true,
      spreadPips: 1,
      maximumDrawdownContributionR: 0.2,
    }));
    const worker = new AdaptivePolicyWorker({
      async loadSegments() {
        return [{
          champion,
          envelope: DEFAULT_OPERATOR_POLICY_ENVELOPE,
          evidence: completedEvidence,
          evidenceWindowStart: '2026-07-01T00:00:00Z',
          evidenceWindowEnd: '2026-08-06T00:00:00Z',
        }];
      },
      async validateChronologically() {
        return {
          completedOutcomes: 60,
          chronologicalFoldCount: 3,
          historicalValidationPassed: true,
          operationalSafetyRegression: true,
          championMetrics: metrics(0.1, 0.2),
          challengerMetrics: metrics(0.3, 0.4),
          evaluatedAt: '2026-08-06T00:00:00Z',
        };
      },
      async saveChallenger() { saved += 1; },
      async saveExperiment() { experiments += 1; },
      async publishValidated() { published += 1; },
    });
    expect(await worker.runOnce()).toBe(1);
    expect(saved).toBe(1);
    expect(experiments).toBe(1);
    expect(published).toBe(0);
  });
});