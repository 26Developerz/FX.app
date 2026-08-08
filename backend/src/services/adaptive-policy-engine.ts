import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { SetupType } from './multi-opportunity-scanner.js';

export type PolicyEnvironment = 'BACKTEST' | 'LIVE';

export type PolicyStatus =
  | 'CHALLENGER'
  | 'CHAMPION'
  | 'SUSPENDED'
  | 'RETIRED';

export type SetupActivation = 'ACTIVE' | 'REDUCED_RISK' | 'OBSERVE_ONLY' | 'SUSPENDED';

export interface AdaptiveScoreWeights {
  trend: number;
  structure: number;
  pattern: number;
  trigger: number;
  volatility: number;
  liquidity: number;
  rewardRisk: number;
}

export interface OperatorPolicyEnvelope {
  envelopeVersion: string;
  detectionScore: { minimum: number; maximum: number };
  armingScore: { minimum: number; maximum: number };
  lockingScore: { minimum: number; maximum: number };
  riskMultiplier: { minimum: number; maximum: number };
  stopMultiplier: { minimum: number; maximum: number };
  targetMultiplier: { minimum: number; maximum: number };
  maximumSpreadPips: number;
  maximumAdverseSlippagePips: number;
  minimumChromaEffectiveSamples: number;
  minimumVetoConfidence: number;
  maximumThresholdChangePerPromotion: number;
  maximumWeightChangePerPromotion: number;
  maximumRiskIncreasePerPromotion: number;
  minimumOutcomesBeforePromotion: number;
  policyCooldownMs: number;
}

export interface AdaptiveVetoPolicy {
  minimumSimilarity: number;
  minimumEffectiveSamples: number;
  reduceSizeStopOutProbability: number;
  vetoStopOutProbability: number;
  reduceSizeConfidence: number;
  vetoConfidence: number;
  minimumExpectedNetR: number;
  maximumFalseVetoRate: number;
  recentEvidenceWeight: number;
  lifetimeEvidenceWeight: number;
  maximumMemoryAgeDays?: number;
}

export interface LearnedSetupPolicy {
  policyId: string;
  parentPolicyId?: string;
  setupType: SetupType;
  pairGroup: string;
  pair?: string;
  volatilityRegime?: string;
  session?: string;
  detectionScore: number;
  armingScore: number;
  lockingScore: number;
  scoreWeights: AdaptiveScoreWeights;
  chromaPolicy: AdaptiveVetoPolicy;
  economics: {
    riskMultiplier: number;
    stopMultiplier: number;
    targetMultiplier: number;
  };
  activation: SetupActivation;
  generatedFromEvidenceAt: string;
  evidenceWindowStart: string;
  evidenceWindowEnd: string;
  status: PolicyStatus;
}

export interface PublishedPolicy {
  policyId: string;
  policyHash: string;
  signature: string;
  environment: PolicyEnvironment;
  envelopeVersion: string;
  effectiveAt: string;
  expiresAt?: string;
  setupPolicies: readonly LearnedSetupPolicy[];
}

export interface PolicyObjective {
  expectancy: number;
  precision: number;
  recall: number;
  coverage: number;
  correctVetoRate: number;
  falseVetoRate: number;
  maximumDrawdown: number;
  costSensitivity: number;
  policyTurnover: number;
}

export interface CompletedPolicyEvidence {
  candidateId: string;
  outcomeKnownAt: string;
  netReturnR: number;
  approved: boolean;
  vetoed: boolean;
  successful: boolean;
  actualOutcome: boolean;
  spreadPips: number;
  maximumDrawdownContributionR: number;
}

export interface EvidenceMetrics {
  objective: PolicyObjective;
  utility: number;
  effectiveSampleSize: number;
  utilityStandardError: number;
  lowerUtilityBound: number;
  upperUtilityBound: number;
}

export interface PolicyValidation {
  completedOutcomes: number;
  chronologicalFoldCount: number;
  historicalValidationPassed: boolean;
  operationalSafetyRegression: boolean;
  championMetrics: EvidenceMetrics;
  challengerMetrics: EvidenceMetrics;
  evaluatedAt: string;
}

export interface PolicyPromotion {
  promotionId: string;
  policyId: string;
  fromStatus: PolicyStatus;
  toStatus: PolicyStatus;
  promotedAt: string;
  reason: string;
}

export interface MultiTimescaleEvidence {
  immediate: EvidenceMetrics;
  shortTerm: EvidenceMetrics;
  mediumTerm: EvidenceMetrics;
  longTerm: EvidenceMetrics;
  lifetime: EvidenceMetrics;
}

export type DriftResponse = 'NONE' | 'REDUCE_RISK' | 'RAISE_LOCK_THRESHOLD' | 'OBSERVE_ONLY' | 'SUSPEND';

const WEIGHT_KEYS = [
  'trend', 'structure', 'pattern', 'trigger', 'volatility', 'liquidity', 'rewardRisk',
] as const satisfies readonly (keyof AdaptiveScoreWeights)[];

export const DEFAULT_OPERATOR_POLICY_ENVELOPE: Readonly<OperatorPolicyEnvelope> = Object.freeze({
  envelopeVersion: 'adaptive-envelope-1.0.0',
  detectionScore: { minimum: 45, maximum: 85 },
  armingScore: { minimum: 60, maximum: 90 },
  lockingScore: { minimum: 70, maximum: 95 },
  riskMultiplier: { minimum: 0.25, maximum: 1 },
  stopMultiplier: { minimum: 0.8, maximum: 1.5 },
  targetMultiplier: { minimum: 1, maximum: 1.8 },
  maximumSpreadPips: 2,
  maximumAdverseSlippagePips: 0.5,
  minimumChromaEffectiveSamples: 20,
  minimumVetoConfidence: 0.8,
  maximumThresholdChangePerPromotion: 2,
  maximumWeightChangePerPromotion: 0.05,
  maximumRiskIncreasePerPromotion: 0.1,
  minimumOutcomesBeforePromotion: 50,
  policyCooldownMs: 7 * 24 * 60 * 60 * 1_000,
});

export const DEFAULT_ADAPTIVE_VETO_POLICY: Readonly<AdaptiveVetoPolicy> = Object.freeze({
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
});

function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.min(maximum, Math.max(minimum, value));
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

export function hashPolicy(value: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;
}

export function signPolicyHash(policyHash: string, secret: string): string {
  if (!secret) throw new Error('Adaptive policy signing secret is required');
  return `hmac-sha256:${createHmac('sha256', secret).update(policyHash).digest('hex')}`;
}

export function verifyPublishedPolicyHmac(policy: PublishedPolicy, secret: string): boolean {
  if (!secret) return false;
  const expected = Buffer.from(signPolicyHash(policy.policyHash, secret));
  const supplied = Buffer.from(policy.signature);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

function publishedPolicyContent(policy: Pick<
  PublishedPolicy,
  'environment' | 'envelopeVersion' | 'effectiveAt' | 'expiresAt' | 'setupPolicies'
>): unknown {
  return {
    environment: policy.environment,
    envelopeVersion: policy.envelopeVersion,
    effectiveAt: policy.effectiveAt,
    expiresAt: policy.expiresAt ?? null,
    setupPolicies: policy.setupPolicies,
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) deepFreeze(entry);
  }
  return value;
}

function normalizeWeights(weights: AdaptiveScoreWeights): AdaptiveScoreWeights {
  const nonnegative = Object.fromEntries(WEIGHT_KEYS.map((key) => [key, Math.max(0, Number(weights[key]) || 0)])) as unknown as AdaptiveScoreWeights;
  const total = WEIGHT_KEYS.reduce((sum, key) => sum + nonnegative[key], 0);
  if (total === 0) throw new Error('Adaptive policy score weights must have positive mass');
  return Object.freeze(Object.fromEntries(
    WEIGHT_KEYS.map((key) => [key, Number((nonnegative[key] / total).toFixed(8))])
  ) as unknown as AdaptiveScoreWeights);
}

function limitChange(value: number, parent: number | undefined, maximumChange: number): number {
  if (parent === undefined) return value;
  return clamp(value, parent - maximumChange, parent + maximumChange);
}

export function clampLearnedPolicy(
  learned: LearnedSetupPolicy,
  envelope: OperatorPolicyEnvelope,
  parent?: LearnedSetupPolicy
): LearnedSetupPolicy {
  const limitedWeights = Object.fromEntries(WEIGHT_KEYS.map((key) => [
    key,
    limitChange(learned.scoreWeights[key], parent?.scoreWeights[key], envelope.maximumWeightChangePerPromotion),
  ])) as unknown as AdaptiveScoreWeights;
  const riskMaximum = parent
    ? Math.min(envelope.riskMultiplier.maximum, parent.economics.riskMultiplier + envelope.maximumRiskIncreasePerPromotion)
    : envelope.riskMultiplier.maximum;
  const detectionScore = clamp(
    limitChange(learned.detectionScore, parent?.detectionScore, envelope.maximumThresholdChangePerPromotion),
    envelope.detectionScore.minimum,
    envelope.detectionScore.maximum
  );
  const armingScore = clamp(
    limitChange(learned.armingScore, parent?.armingScore, envelope.maximumThresholdChangePerPromotion),
    Math.max(envelope.armingScore.minimum, detectionScore),
    envelope.armingScore.maximum
  );
  const lockingScore = clamp(
    limitChange(learned.lockingScore, parent?.lockingScore, envelope.maximumThresholdChangePerPromotion),
    Math.max(envelope.lockingScore.minimum, armingScore),
    envelope.lockingScore.maximum
  );
  return Object.freeze({
    ...learned,
    detectionScore,
    armingScore,
    lockingScore,
    scoreWeights: normalizeWeights(limitedWeights),
    chromaPolicy: Object.freeze({
      ...learned.chromaPolicy,
      minimumSimilarity: clamp(learned.chromaPolicy.minimumSimilarity, 0, 1),
      minimumEffectiveSamples: Math.max(envelope.minimumChromaEffectiveSamples, Math.floor(learned.chromaPolicy.minimumEffectiveSamples)),
      reduceSizeStopOutProbability: clamp(learned.chromaPolicy.reduceSizeStopOutProbability, 0, 1),
      vetoStopOutProbability: clamp(learned.chromaPolicy.vetoStopOutProbability, learned.chromaPolicy.reduceSizeStopOutProbability, 1),
      reduceSizeConfidence: clamp(learned.chromaPolicy.reduceSizeConfidence, 0, 1),
      vetoConfidence: clamp(learned.chromaPolicy.vetoConfidence, envelope.minimumVetoConfidence, 1),
      maximumFalseVetoRate: clamp(learned.chromaPolicy.maximumFalseVetoRate, 0, 1),
      recentEvidenceWeight: clamp(learned.chromaPolicy.recentEvidenceWeight, 0, 1),
      lifetimeEvidenceWeight: clamp(learned.chromaPolicy.lifetimeEvidenceWeight, 0, 1),
    }),
    economics: Object.freeze({
      riskMultiplier: clamp(learned.economics.riskMultiplier, envelope.riskMultiplier.minimum, riskMaximum),
      stopMultiplier: clamp(learned.economics.stopMultiplier, envelope.stopMultiplier.minimum, envelope.stopMultiplier.maximum),
      targetMultiplier: clamp(learned.economics.targetMultiplier, envelope.targetMultiplier.minimum, envelope.targetMultiplier.maximum),
    }),
  });
}

export function calculatePolicyUtility(metrics: PolicyObjective): number {
  return (
    metrics.expectancy * 0.3 +
    metrics.precision * 0.15 +
    metrics.coverage * 0.1 +
    metrics.correctVetoRate * 0.1 -
    metrics.falseVetoRate * 0.15 -
    metrics.maximumDrawdown * 0.1 -
    metrics.costSensitivity * 0.05 -
    metrics.policyTurnover * 0.05
  );
}

export function evaluatePolicyEvidence(evidence: readonly CompletedPolicyEvidence[]): EvidenceMetrics {
  const valid = evidence.filter((item) =>
    Number.isFinite(item.netReturnR) && Number.isFinite(item.spreadPips) &&
    Number.isFinite(item.maximumDrawdownContributionR)
  );
  const count = valid.length;
  const approved = valid.filter((item) => item.approved);
  const successful = valid.filter((item) => item.successful);
  const vetoed = valid.filter((item) => item.vetoed);
  const correctVeto = vetoed.filter((item) => !item.successful);
  const falseVeto = vetoed.filter((item) => item.successful);
  const weights = valid.map((item) => item.actualOutcome ? 1 : 0.7);
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const squaredWeightSum = weights.reduce((sum, weight) => sum + weight ** 2, 0);
  const weightedReturns = valid.map((item, index) => item.netReturnR * weights[index]);
  const expectancy = weightSum > 0 ? weightedReturns.reduce((sum, value) => sum + value, 0) / weightSum : 0;
  const effectiveSampleSize = squaredWeightSum > 0 ? weightSum ** 2 / squaredWeightSum : 0;
  const variance = weightSum > 0
    ? valid.reduce((sum, item, index) => sum + weights[index] * (item.netReturnR - expectancy) ** 2, 0) / weightSum
    : 0;
  const objective: PolicyObjective = {
    expectancy,
    precision: approved.length > 0 ? approved.filter((item) => item.successful).length / approved.length : 0,
    recall: successful.length > 0 ? approved.filter((item) => item.successful).length / successful.length : 0,
    coverage: count > 0 ? approved.length / count : 0,
    correctVetoRate: vetoed.length > 0 ? correctVeto.length / vetoed.length : 0,
    falseVetoRate: vetoed.length > 0 ? falseVeto.length / vetoed.length : 0,
    maximumDrawdown: valid.reduce((maximum, item) => Math.max(maximum, Math.max(0, item.maximumDrawdownContributionR)), 0),
    costSensitivity: count > 0 ? valid.reduce((sum, item) => sum + item.spreadPips, 0) / count : 0,
    policyTurnover: 0,
  };
  const utility = calculatePolicyUtility(objective);
  const utilityStandardError = effectiveSampleSize > 1 ? Math.sqrt(variance / effectiveSampleSize) : Number.POSITIVE_INFINITY;
  const margin = Number.isFinite(utilityStandardError) ? 1.96 * utilityStandardError : Number.POSITIVE_INFINITY;
  return Object.freeze({
    objective: Object.freeze(objective),
    utility,
    effectiveSampleSize,
    utilityStandardError,
    lowerUtilityBound: utility - margin,
    upperUtilityBound: utility + margin,
  });
}

export function evaluateEvidenceTimescales(
  evidence: readonly CompletedPolicyEvidence[],
  now = new Date()
): MultiTimescaleEvidence {
  const chronological = [...evidence].sort((left, right) =>
    new Date(left.outcomeKnownAt).getTime() - new Date(right.outcomeKnownAt).getTime()
  );
  const since = (days: number) => chronological.filter((item) =>
    now.getTime() - new Date(item.outcomeKnownAt).getTime() <= days * 86_400_000
  );
  return Object.freeze({
    immediate: evaluatePolicyEvidence(chronological.slice(-50)),
    shortTerm: evaluatePolicyEvidence(since(30)),
    mediumTerm: evaluatePolicyEvidence(since(180)),
    longTerm: evaluatePolicyEvidence(since(3 * 365)),
    lifetime: evaluatePolicyEvidence(chronological),
  });
}

export function assessConceptDrift(evidence: MultiTimescaleEvidence): DriftResponse {
  const recent = evidence.shortTerm;
  const lifetime = evidence.lifetime;
  if (recent.effectiveSampleSize < 10 || lifetime.effectiveSampleSize < 20) return 'NONE';
  const expectancyDrop = lifetime.objective.expectancy - recent.objective.expectancy;
  const precisionDrop = lifetime.objective.precision - recent.objective.precision;
  if (recent.objective.expectancy < -0.5 && expectancyDrop > 0.75) return 'SUSPEND';
  if (recent.objective.expectancy < -0.2 && expectancyDrop > 0.4) return 'OBSERVE_ONLY';
  if (precisionDrop > 0.2 || expectancyDrop > 0.25) return 'RAISE_LOCK_THRESHOLD';
  if (precisionDrop > 0.1 || expectancyDrop > 0.1) return 'REDUCE_RISK';
  return 'NONE';
}

export function generatePolicyChallenger(input: {
  champion: LearnedSetupPolicy;
  evidence: EvidenceMetrics;
  envelope: OperatorPolicyEnvelope;
  evidenceWindowStart: string;
  evidenceWindowEnd: string;
}): LearnedSetupPolicy | null {
  if (input.evidence.effectiveSampleSize < input.envelope.minimumOutcomesBeforePromotion) return null;
  const weak = input.evidence.objective.expectancy < 0 || input.evidence.objective.falseVetoRate > input.champion.chromaPolicy.maximumFalseVetoRate;
  const proposed: LearnedSetupPolicy = {
    ...input.champion,
    policyId: randomUUID(),
    parentPolicyId: input.champion.policyId,
    detectionScore: input.champion.detectionScore + (weak ? 2 : -1),
    armingScore: input.champion.armingScore + (weak ? 2 : -1),
    lockingScore: input.champion.lockingScore + (weak ? 2 : -1),
    economics: {
      ...input.champion.economics,
      riskMultiplier: weak
        ? input.champion.economics.riskMultiplier - 0.1
        : input.champion.economics.riskMultiplier,
    },
    activation: weak && input.evidence.objective.expectancy < -0.25 ? 'OBSERVE_ONLY' : input.champion.activation,
    generatedFromEvidenceAt: new Date().toISOString(),
    evidenceWindowStart: input.evidenceWindowStart,
    evidenceWindowEnd: input.evidenceWindowEnd,
    status: 'CHALLENGER',
  };
  return clampLearnedPolicy(proposed, input.envelope, input.champion);
}

export function validatePolicyPublication(input: {
  policy: LearnedSetupPolicy;
  champion: LearnedSetupPolicy;
  validation: PolicyValidation;
  envelope: OperatorPolicyEnvelope;
  lastPromotionAt?: string;
  targetEnvironment: PolicyEnvironment;
  liveReleaseAuthorized?: boolean;
  now?: Date;
}): { allowed: boolean; reasons: readonly string[] } {
  const now = input.now ?? new Date();
  const bounded = clampLearnedPolicy(input.policy, input.envelope, input.champion);
  const reasons = [
    ...(hashPolicy(bounded) !== hashPolicy(input.policy) ? ['POLICY_OUTSIDE_ENVELOPE'] : []),
    ...(input.validation.completedOutcomes < input.envelope.minimumOutcomesBeforePromotion ? ['INSUFFICIENT_OUTCOMES'] : []),
    ...(input.validation.chronologicalFoldCount < 2 ? ['INSUFFICIENT_CHRONOLOGICAL_FOLDS'] : []),
    ...(!input.validation.historicalValidationPassed ? ['HISTORICAL_VALIDATION_REQUIRED'] : []),
    ...(input.validation.operationalSafetyRegression ? ['OPERATIONAL_SAFETY_REGRESSION'] : []),
    ...(input.validation.challengerMetrics.lowerUtilityBound <= input.validation.championMetrics.upperUtilityBound ? ['UTILITY_CONFIDENCE_OVERLAP'] : []),
    ...(input.lastPromotionAt && now.getTime() - new Date(input.lastPromotionAt).getTime() < input.envelope.policyCooldownMs ? ['POLICY_COOLDOWN_ACTIVE'] : []),
    ...(input.targetEnvironment === 'LIVE' && !input.liveReleaseAuthorized ? ['LIVE_RELEASE_AUTHORIZATION_REQUIRED'] : []),
  ];
  return Object.freeze({ allowed: reasons.length === 0, reasons: Object.freeze(reasons) });
}

export class AtomicPolicyCache {
  private current: PublishedPolicy | null = null;

  publish(policy: PublishedPolicy, verifySignature: (policy: PublishedPolicy) => boolean, now = new Date()): boolean {
    if (policy.policyHash !== hashPolicy(publishedPolicyContent(policy))) return false;
    if (!verifySignature(policy)) return false;
    if (new Date(policy.effectiveAt) > now) return false;
    if (policy.expiresAt && new Date(policy.expiresAt) <= now) return false;
    this.current = deepFreeze(structuredClone(policy));
    return true;
  }

  getPublishedPolicy(): PublishedPolicy | null {
    return this.current;
  }

  resolve(input: {
    setupType: SetupType;
    pair: string;
    pairGroup: string;
    volatilityRegime?: string;
    session?: string;
  }): LearnedSetupPolicy | null {
    const policies = this.current?.setupPolicies.filter((policy) =>
      policy.setupType === input.setupType && policy.status === 'CHAMPION' && policy.activation !== 'SUSPENDED'
    ) ?? [];
    const ranked = policies.map((policy) => ({
      policy,
      specificity:
        (policy.pair === input.pair ? 16 : policy.pair ? -100 : 0) +
        (policy.pairGroup === input.pairGroup ? 8 : policy.pairGroup === 'GLOBAL' ? 0 : -100) +
        (policy.volatilityRegime === input.volatilityRegime ? 4 : policy.volatilityRegime ? -100 : 0) +
        (policy.session === input.session ? 2 : policy.session ? -100 : 0),
    })).filter((entry) => entry.specificity >= 0)
      .sort((left, right) => right.specificity - left.specificity);
    return ranked[0]?.policy ?? null;
  }
}

export function createPublishedPolicy(input: {
  policyId?: string;
  environment: PolicyEnvironment;
  envelopeVersion: string;
  effectiveAt: string;
  expiresAt?: string;
  setupPolicies: readonly LearnedSetupPolicy[];
  sign: (policyHash: string) => string;
}): PublishedPolicy {
  const policyHash = hashPolicy(publishedPolicyContent(input));
  return Object.freeze({
    policyId: input.policyId ?? randomUUID(),
    policyHash,
    signature: input.sign(policyHash),
    environment: input.environment,
    envelopeVersion: input.envelopeVersion,
    effectiveAt: input.effectiveAt,
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    setupPolicies: Object.freeze([...input.setupPolicies]),
  });
}