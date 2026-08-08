import {
  pgTable,
  pgEnum,
  smallint,
  uuid,
  text,
  varchar,
  timestamp,
  boolean,
  integer,
  real,
  numeric,
  bigint,
  bigserial,
  unique,
  primaryKey,
  index,
  uniqueIndex,
  jsonb,
} from 'drizzle-orm/pg-core';
import { user } from './auth-schema.js';

export const directionEnum = pgEnum('direction_enum', ['LONG', 'SHORT']);
export const statusEnum = pgEnum('status_enum', ['open', 'closed', 'cancelled']);

export const tradingEnvironmentState = pgTable('trading_environment_state', {
  id: smallint('id').primaryKey(),
  environment: text('environment').notNull(),
  liveBoundaryCrossed: boolean('live_boundary_crossed').notNull().default(false),
  liveAuthority: numeric('live_authority', { precision: 6, scale: 5, mode: 'number' })
    .notNull().default(0),
  firstEnteredLiveAt: timestamp('first_entered_live_at', { withTimezone: true }),
  authorityUpdatedAt: timestamp('authority_updated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const deploymentGenerations = pgTable('deployment_generations', {
  deploymentId: uuid('deployment_id').primaryKey(),
  version: text('version').notNull(),
  gitCommit: text('git_commit').notNull(),
  buildHash: varchar('build_hash', { length: 64 }).notNull(),
  configHash: varchar('config_hash', { length: 64 }).notNull(),
  strategyVersion: varchar('strategy_version', { length: 64 }).notNull(),
  featureVersion: varchar('feature_version', { length: 64 }).notNull(),
  embeddingVersion: varchar('embedding_version', { length: 64 }).notNull(),
  migrationVersion: integer('migration_version').notNull(),
  minimumSchemaVersion: integer('minimum_schema_version').notNull(),
  maximumSchemaVersion: integer('maximum_schema_version').notNull(),
  status: varchar('status', { length: 16 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  activatedAt: timestamp('activated_at', { withTimezone: true }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  failureReason: text('failure_reason'),
});

export const deploymentRuntimeState = pgTable('deployment_runtime_state', {
  id: smallint('id').primaryKey(),
  activeDeploymentId: uuid('active_deployment_id').references(() => deploymentGenerations.deploymentId),
  previousDeploymentId: uuid('previous_deployment_id').references(() => deploymentGenerations.deploymentId),
  updateDeploymentId: uuid('update_deployment_id').references(() => deploymentGenerations.deploymentId),
  updateState: varchar('update_state', { length: 24 }).notNull().default('IDLE'),
  updateInProgress: boolean('update_in_progress').notNull().default(false),
  updateOwnerId: text('update_owner_id'),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
  updateStartedAt: timestamp('update_started_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const intelligenceCheckpoints = pgTable('intelligence_checkpoints', {
  checkpointId: uuid('checkpoint_id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  environment: varchar('environment', { length: 12 }).notNull(),
  liveAuthority: numeric('live_authority', { precision: 6, scale: 5, mode: 'number' }).notNull(),
  strategyVersion: varchar('strategy_version', { length: 64 }).notNull(),
  featureVersion: varchar('feature_version', { length: 64 }).notNull(),
  embeddingVersion: varchar('embedding_version', { length: 64 }).notNull(),
  lastMarketTimestampByPair: jsonb('last_market_timestamp_by_pair')
    .$type<Readonly<Record<string, number>>>().notNull(),
  lastMarketSequence: bigint('last_market_sequence', { mode: 'number' }).notNull().default(0),
  lastCandidateSequence: bigint('last_candidate_sequence', { mode: 'number' }).notNull().default(0),
  lastOutcomeSequence: bigint('last_outcome_sequence', { mode: 'number' }).notNull().default(0),
  lastChromaWriteSequence: bigint('last_chroma_write_sequence', { mode: 'number' }).notNull().default(0),
  lastLearningCheckpoint: text('last_learning_checkpoint').notNull(),
  postgresLsn: text('postgres_lsn'),
  chromaCollection: text('chroma_collection').notNull(),
  previousCheckpointHash: varchar('previous_checkpoint_hash', { length: 64 }),
  checkpointHash: varchar('checkpoint_hash', { length: 64 }).notNull().unique(),
  kmsSignature: text('kms_signature'),
  archiveObject: text('archive_object'),
  archiveGeneration: text('archive_generation'),
  archiveVerifiedAt: timestamp('archive_verified_at', { withTimezone: true }),
});

export const secureRuntimeState = pgTable('secure_runtime_state', {
  id: smallint('id').primaryKey(),
  intelligenceHealth: varchar('intelligence_health', { length: 32 })
    .notNull().default('STATE_REBUILDING'),
  securityIntegrity: varchar('security_integrity', { length: 16 })
    .notNull().default('VERIFYING'),
  releaseAuthorized: boolean('release_authorized').notNull().default(false),
  securityGeneration: bigint('security_generation', { mode: 'number' }).notNull().default(0),
  memoryGeneration: bigint('memory_generation', { mode: 'number' }).notNull().default(0),
  lastVerifiedCheckpointId: uuid('last_verified_checkpoint_id')
    .references(() => intelligenceCheckpoints.checkpointId),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const securityEvents = pgTable(
  'security_events',
  {
    eventId: uuid('event_id').primaryKey(),
    sequence: bigserial('sequence', { mode: 'number' }).notNull(),
    eventType: varchar('event_type', { length: 40 }).notNull(),
    reason: text('reason').notNull(),
    securityGeneration: bigint('security_generation', { mode: 'number' }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
  },
  (table) => ({ sequenceUnique: uniqueIndex('security_events_sequence_idx').on(table.sequence) })
);

export const recoveryEvents = pgTable(
  'recovery_events',
  {
    eventId: uuid('event_id').primaryKey(),
    sequence: bigserial('sequence', { mode: 'number' }).notNull(),
    pair: varchar('pair', { length: 12 }),
    eventTimeMs: bigint('event_time_ms', { mode: 'number' }).notNull(),
    receivedAtMs: bigint('received_at_ms', { mode: 'number' }).notNull(),
    eventType: varchar('event_type', { length: 40 }).notNull(),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    payloadHash: varchar('payload_hash', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    sequenceUnique: uniqueIndex('recovery_events_sequence_idx').on(table.sequence),
    typeSequenceIndex: index('recovery_events_type_sequence_idx').on(table.eventType, table.sequence),
    pairSequenceIndex: index('recovery_events_pair_sequence_idx').on(table.pair, table.sequence),
  })
);

export const pairMarketContinuity = pgTable('pair_market_continuity', {
  pair: varchar('pair', { length: 12 }).primaryKey(),
  generation: bigint('generation', { mode: 'number' }).notNull().default(0),
  continuous: boolean('continuous').notNull().default(false),
  lastContinuousMarketMs: bigint('last_continuous_market_ms', { mode: 'number' }),
  missingFromMs: bigint('missing_from_ms', { mode: 'number' }),
  restoredAtMs: bigint('restored_at_ms', { mode: 'number' }),
  missingBars: integer('missing_bars').notNull().default(0),
  featureVersion: varchar('feature_version', { length: 64 }).notNull(),
  featureHash: varchar('feature_hash', { length: 64 }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const memoryIndexWatermarks = pgTable('memory_index_watermarks', {
  collectionName: text('collection_name').primaryKey(),
  embeddingVersion: varchar('embedding_version', { length: 64 }).notNull(),
  latestPostgresOutcomeSequence: bigint('latest_postgres_outcome_sequence', { mode: 'number' })
    .notNull().default(0),
  latestChromaOutcomeSequence: bigint('latest_chroma_outcome_sequence', { mode: 'number' })
    .notNull().default(0),
  lastVerifiedSequence: bigint('last_verified_sequence', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const durableJobs = pgTable(
  'durable_jobs',
  {
    jobId: uuid('job_id').primaryKey(),
    stableKey: text('stable_key').notNull().unique(),
    jobType: varchar('job_type', { length: 40 }).notNull(),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    state: varchar('state', { length: 16 }).notNull().default('PENDING'),
    attemptCount: integer('attempt_count').notNull().default(0),
    leaseOwnerId: text('lease_owner_id'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    claimIndex: index('durable_jobs_claim_idx').on(table.state, table.leaseExpiresAt, table.createdAt),
  })
);

export const brokerCredentials = pgTable(
  'broker_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    apiKey: text('api_key').notNull(),
    accountId: text('account_id').notNull(),
    isActive: boolean('is_active').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    userIdUnique: unique().on(table.userId),
  })
);

export const trades = pgTable('trades', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  brokerTradeId: text('broker_trade_id').notNull(),
  instrument: text('instrument').notNull(),
  direction: directionEnum('direction').notNull(),
  units: real('units').notNull(),
  entryPrice: real('entry_price').notNull(),
  currentPrice: real('current_price'),
  status: statusEnum('status').notNull().default('open'),
  pnl: real('pnl'),
  openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const priceSnapshots = pgTable('price_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  instrument: text('instrument').notNull(),
  bid: real('bid').notNull(),
  ask: real('ask').notNull(),
  spread: real('spread').notNull(),
  timestamp: timestamp('timestamp', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const brokerExecutions = pgTable(
  'broker_executions',
  {
    executionId: text('execution_id').primaryKey(),
    orderId: integer('order_id'),
    permanentId: text('permanent_id'),
    account: text('account'),
    instrument: text('instrument').notNull(),
    side: text('side'),
    quantity: real('quantity').notNull(),
    price: real('price').notNull(),
    commission: real('commission').notNull().default(0),
    commissionCurrency: text('commission_currency'),
    realizedPnl: real('realized_pnl'),
    grossPips: real('gross_pips'),
    exitReason: text('exit_reason'),
    patternDocumentId: text('pattern_document_id'),
    liquidation: boolean('liquidation').notNull().default(false),
    brokerExecutedAt: text('broker_executed_at'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    instrumentReceivedIndex: index('broker_executions_instrument_received_idx')
      .on(table.instrument, table.receivedAt),
    patternDocumentIndex: index('broker_executions_pattern_document_idx')
      .on(table.patternDocumentId),
  })
);

export const brokerErrorLog = pgTable(
  'broker_error_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: integer('request_id'),
    errorCode: integer('error_code').notNull(),
    errorMessage: text('error_message').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    codeOccurredIndex: index('broker_error_log_code_occurred_idx')
      .on(table.errorCode, table.occurredAt),
  })
);

export const vetoCandidateSnapshots = pgTable(
  'veto_candidate_snapshots',
  {
    adviceId: varchar('advice_id', { length: 64 }).primaryKey(),
    previewId: varchar('preview_id', { length: 64 }).notNull(),
    candidateId: uuid('candidate_id'),
    signalId: uuid('signal_id'),
    snapshotId: uuid('snapshot_id'),
    intentId: uuid('intent_id'),
    clientRequestId: text('client_request_id'),
    patternDocumentId: text('pattern_document_id'),
    symbol: varchar('symbol', { length: 12 }).notNull(),
    direction: varchar('direction', { length: 4 }).notNull(),
    entryPrice: numeric('entry_price', { precision: 12, scale: 5 }).notNull(),
    initialStopLoss: numeric('initial_stop_loss', { precision: 12, scale: 5 }).notNull(),
    initialTakeProfit: numeric('initial_take_profit', { precision: 12, scale: 5 }).notNull(),
    entrySpreadPips: numeric('entry_spread_pips', { precision: 6, scale: 2 }).notNull(),
    liveRiskUsd: numeric('paper_risk_usd', { precision: 16, scale: 4 }),
    chromaVetoApplied: boolean('chroma_veto_applied').notNull(),
    regimeSignature: varchar('regime_signature', { length: 128 }).notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    symbolCapturedIndex: index('idx_veto_snapshots_lookup')
      .on(table.symbol, table.capturedAt.desc()),
  })
);

export const historicalCandlesDurable = pgTable(
  'historical_candles_durable',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    symbol: varchar('symbol', { length: 12 }).notNull(),
    timestampMs: bigint('timestamp_ms', { mode: 'number' }).notNull(),
    openPrice: numeric('open_price', { precision: 12, scale: 5 }).notNull(),
    highPrice: numeric('high_price', { precision: 12, scale: 5 }).notNull(),
    lowPrice: numeric('low_price', { precision: 12, scale: 5 }).notNull(),
    closePrice: numeric('close_price', { precision: 12, scale: 5 }).notNull(),
    volume: numeric('volume', { precision: 18, scale: 2 }).notNull(),
    insertedAt: timestamp('inserted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    symbolTimestampUnique: uniqueIndex('idx_durable_candles_unique')
      .on(table.symbol, table.timestampMs.desc()),
  })
);

export const durablePatternSignatures = pgTable(
  'durable_pattern_signatures',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    symbol: varchar('symbol', { length: 12 }).notNull(),
    throughTimestampMs: bigint('through_timestamp_ms', { mode: 'number' }).notNull(),
    candleCount: integer('candle_count').notNull(),
    signature: text('signature').notNull(),
    regime: varchar('regime', { length: 64 }).notNull(),
    calculatedAt: timestamp('calculated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    symbolTimestampUnique: uniqueIndex('idx_durable_pattern_signatures_unique')
      .on(table.symbol, table.throughTimestampMs.desc()),
  })
);

export const intentReservations = pgTable(
  'intent_reservations',
  {
    accountId: text('account_id').notNull(),
    mode: varchar('mode', { length: 16 }).notNull(),
    intentId: uuid('intent_id').notNull(),
    intentPayload: jsonb('intent_payload').$type<import('../../services/unified-execution-pipeline.js').OrderIntent>(),
    clientRequestId: text('client_request_id'),
    state: varchar('state', { length: 32 }).notNull(),
    executionAttemptId: text('execution_attempt_id'),
    brokerOrderId: text('broker_order_id'),
    takeProfitOrderId: text('take_profit_order_id'),
    protectiveStopOrderId: text('protective_stop_order_id'),
    permanentId: text('permanent_id'),
    orderRef: text('order_ref'),
    deploymentId: uuid('deployment_id').notNull()
      .default('00000000-0000-4000-8000-000000000000')
      .references(() => deploymentGenerations.deploymentId),
    securityGeneration: bigint('security_generation', { mode: 'number' }).notNull().default(0),
    marketGeneration: bigint('market_generation', { mode: 'number' }).notNull().default(0),
    memoryGeneration: bigint('memory_generation', { mode: 'number' }).notNull().default(0),
    executionOwnerId: text('execution_owner_id').notNull().default('LEGACY_PAPER_EXECUTOR'),
    previousExecutionOwnerId: text('previous_execution_owner_id'),
    ownershipGeneration: bigint('ownership_generation', { mode: 'number' }).notNull().default(0),
    ownershipTransferredAt: timestamp('ownership_transferred_at', { withTimezone: true }),
    takeProfitAcknowledged: boolean('take_profit_acknowledged').notNull().default(false),
    protectiveStopAcknowledged: boolean('protective_stop_acknowledged').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    identity: primaryKey({ columns: [table.accountId, table.mode, table.intentId] }),
    stateIndex: index('intent_reservations_state_idx').on(table.state, table.updatedAt),
    ownerStateIndex: index('intent_reservations_owner_state_idx')
      .on(table.executionOwnerId, table.state, table.updatedAt),
  })
);

export const intentOwnershipTransfers = pgTable(
  'intent_ownership_transfers',
  {
    transferId: uuid('transfer_id').primaryKey(),
    accountId: text('account_id').notNull(),
    mode: varchar('mode', { length: 16 }).notNull(),
    intentId: uuid('intent_id').notNull(),
    previousExecutionOwnerId: text('previous_execution_owner_id').notNull(),
    executionOwnerId: text('execution_owner_id').notNull(),
    ownershipGeneration: bigint('ownership_generation', { mode: 'number' }).notNull(),
    stateAtTransfer: varchar('state_at_transfer', { length: 32 }).notNull(),
    intentVersionAtTransfer: integer('intent_version_at_transfer').notNull(),
    transferredAt: timestamp('transferred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    identityGeneration: unique('intent_ownership_transfers_identity_unique').on(
      table.accountId,
      table.mode,
      table.intentId,
      table.ownershipGeneration
    ),
  })
);

export const positionLots = pgTable(
  'position_lots',
  {
    positionLotId: uuid('position_lot_id').primaryKey(),
    accountId: text('account_id').notNull(),
    intentId: uuid('intent_id').notNull(),
    correlationId: uuid('correlation_id').notNull(),
    entryBrokerOrderId: text('entry_broker_order_id').notNull(),
    entryPermanentId: text('entry_permanent_id'),
    entryExecutionId: text('entry_execution_id').notNull().unique(),
    instrument: varchar('instrument', { length: 12 }).notNull(),
    quantity: real('quantity').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    intentIndex: uniqueIndex('position_lots_intent_idx').on(table.accountId, table.intentId),
  })
);

export const protectiveActions = pgTable(
  'protective_actions',
  {
    actionId: uuid('action_id').primaryKey(),
    kind: varchar('kind', { length: 12 }).notNull(),
    positionLotId: uuid('position_lot_id').notNull()
      .references(() => positionLots.positionLotId),
    causationId: text('causation_id').notNull(),
    correlationId: uuid('correlation_id').notNull(),
    brokerOrderId: text('broker_order_id'),
    permanentId: text('permanent_id'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull(),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    state: varchar('state', { length: 20 }).notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    brokerOrderIndex: index('protective_actions_broker_order_idx').on(table.brokerOrderId),
    lotTimeIndex: index('protective_actions_lot_time_idx').on(table.positionLotId, table.requestedAt),
    causalActionUnique: uniqueIndex('protective_actions_causal_action_idx')
      .on(table.kind, table.positionLotId, table.causationId),
  })
);

export const realizedExecutionOutcomes = pgTable(
  'realized_execution_outcomes',
  {
    realizedOutcomeId: uuid('realized_outcome_id').primaryKey(),
    positionLotId: uuid('position_lot_id').notNull()
      .references(() => positionLots.positionLotId),
    closeActionId: uuid('close_action_id').notNull()
      .references(() => protectiveActions.actionId),
    closeExecutionId: text('close_execution_id').notNull().unique(),
    commission: real('commission').notNull(),
    commissionCurrency: text('commission_currency'),
    realizedPnl: real('realized_pnl'),
    completedAt: timestamp('completed_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }
);

export const fxExperienceAggregates = pgTable(
  'fx_experience_aggregates',
  {
    aggregateId: uuid('aggregate_id').primaryKey().defaultRandom(),
    pair: varchar('pair', { length: 6 }).notNull(),
    setupType: varchar('setup_type', { length: 64 }).notNull(),
    side: varchar('side', { length: 4 }).notNull(),
    trendRegime: varchar('trend_regime', { length: 64 }).notNull(),
    volatilityRegime: varchar('volatility_regime', { length: 64 }).notNull(),
    session: varchar('session', { length: 32 }).notNull(),
    strategyVersion: varchar('strategy_version', { length: 64 }).notNull(),
    featureVersion: varchar('feature_version', { length: 64 }).notNull(),
    sampleCount: bigint('sample_count', { mode: 'number' }).notNull().default(0),
    wins: bigint('wins', { mode: 'number' }).notNull().default(0),
    losses: bigint('losses', { mode: 'number' }).notNull().default(0),
    stops: bigint('stops', { mode: 'number' }).notNull().default(0),
    meanNetR: numeric('mean_net_r', { precision: 18, scale: 8 }).notNull().default('0'),
    varianceNetR: numeric('variance_net_r', { precision: 18, scale: 8 }).notNull().default('0'),
    meanMfeR: numeric('mean_mfe_r', { precision: 18, scale: 8 }).notNull().default('0'),
    meanMaeR: numeric('mean_mae_r', { precision: 18, scale: 8 }).notNull().default('0'),
    firstObservedAt: timestamp('first_observed_at', { withTimezone: true }).notNull(),
    lastObservedAt: timestamp('last_observed_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dimensionsUnique: uniqueIndex('fx_experience_aggregates_dimensions_idx').on(
      table.pair, table.setupType, table.side, table.trendRegime,
      table.volatilityRegime, table.session, table.strategyVersion, table.featureVersion
    ),
  })
);

export const storageArchiveManifests = pgTable(
  'storage_archive_manifests',
  {
    archiveId: uuid('archive_id').primaryKey().defaultRandom(),
    artifactType: varchar('artifact_type', { length: 32 }).notNull(),
    localPath: text('local_path').notNull(),
    objectName: text('object_name').notNull().unique(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    state: varchar('state', { length: 20 }).notNull().default('PENDING'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    localDeletedAt: timestamp('local_deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  }
);

export const currencyMacroReleases = pgTable(
  'currency_macro_releases',
  {
    releaseId: uuid('release_id').primaryKey(),
    currency: varchar('currency', { length: 3 }).notNull(),
    source: varchar('source', { length: 64 }).notNull(),
    sourceRevisionId: text('source_revision_id').notNull(),
    observationPeriod: varchar('observation_period', { length: 32 }).notNull(),
    firstKnownAt: timestamp('first_known_at', { withTimezone: true }).notNull(),
    payload: jsonb('payload').$type<import('../../services/market-state-features.js').CurrencyMacroState>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    revisionUnique: uniqueIndex('currency_macro_releases_revision_idx')
      .on(table.source, table.sourceRevisionId),
    asOfIndex: index('currency_macro_releases_asof_idx')
      .on(table.currency, table.firstKnownAt),
  })
);

export const economicNewsEvents = pgTable(
  'economic_news_events',
  {
    eventId: uuid('event_id').primaryKey(),
    source: varchar('source', { length: 64 }).notNull(),
    sourceEventId: text('source_event_id').notNull(),
    currencies: jsonb('currencies').$type<readonly string[]>().notNull(),
    eventTime: timestamp('event_time', { withTimezone: true }).notNull(),
    firstKnownAt: timestamp('first_known_at', { withTimezone: true }).notNull(),
    sentiment: real('sentiment').notNull(),
    hawkishness: real('hawkishness').notNull(),
    inflationConcern: real('inflation_concern').notNull(),
    growthConcern: real('growth_concern').notNull(),
    riskOffScore: real('risk_off_score').notNull(),
    noveltyScore: real('novelty_score').notNull(),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    sourceEventUnique: uniqueIndex('economic_news_events_source_event_idx')
      .on(table.source, table.sourceEventId),
    asOfIndex: index('economic_news_events_asof_idx').on(table.eventTime, table.firstKnownAt),
  })
);

export const opportunitySnapshots = pgTable(
  'opportunity_snapshots',
  {
    snapshotId: uuid('snapshot_id').primaryKey(),
    candidateId: uuid('candidate_id').notNull(),
    signalId: uuid('signal_id').notNull().unique(),
    strategyRunId: uuid('strategy_run_id').notNull(),
    pair: varchar('pair', { length: 12 }).notNull(),
    side: varchar('side', { length: 4 }).notNull(),
    marketEventTime: timestamp('market_event_time', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    decisionTime: timestamp('decision_time', { withTimezone: true }).notNull(),
    strategyVersion: varchar('strategy_version', { length: 32 }).notNull(),
    featureVersion: varchar('feature_version', { length: 32 }).notNull(),
    normalizationVersion: varchar('normalization_version', { length: 32 }).notNull(),
    configurationHash: varchar('configuration_hash', { length: 71 }).notNull(),
    bid: numeric('bid', { precision: 16, scale: 8 }).notNull(),
    ask: numeric('ask', { precision: 16, scale: 8 }).notNull(),
    spreadPips: numeric('spread_pips', { precision: 10, scale: 4 }).notNull(),
    atrPips: numeric('atr_pips', { precision: 12, scale: 4 }).notNull(),
    structureRegime: varchar('structure_regime', { length: 128 }).notNull(),
    featureVector: jsonb('feature_vector').$type<readonly number[]>().notNull(),
    featureHash: varchar('feature_hash', { length: 71 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    candidateIndex: uniqueIndex('opportunity_snapshots_candidate_idx').on(table.candidateId),
    decisionIndex: index('opportunity_snapshots_decision_idx').on(table.pair, table.decisionTime),
  })
);

export const opportunityEvents = pgTable(
  'opportunity_events',
  {
    eventId: uuid('event_id').primaryKey(),
    eventType: varchar('event_type', { length: 40 }).notNull(),
    candidateId: uuid('candidate_id').notNull(),
    strategyRunId: uuid('strategy_run_id').notNull(),
    signalId: uuid('signal_id'),
    snapshotId: uuid('snapshot_id').references(() => opportunitySnapshots.snapshotId),
    intentId: uuid('intent_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    correlationId: uuid('correlation_id').notNull(),
    causationId: uuid('causation_id'),
    schemaVersion: varchar('schema_version', { length: 32 }).notNull(),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    payloadHash: varchar('payload_hash', { length: 71 }).notNull(),
  },
  (table) => ({
    candidateTimeIndex: index('opportunity_events_candidate_time_idx')
      .on(table.candidateId, table.occurredAt),
  })
);

export const scannerFeatureSnapshots = pgTable(
  'scanner_feature_snapshots',
  {
    snapshotId: uuid('snapshot_id').primaryKey(),
    strategyRunId: uuid('strategy_run_id').notNull(),
    pair: varchar('pair', { length: 12 }).notNull(),
    marketEventTime: timestamp('market_event_time', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    calculatedAt: timestamp('calculated_at', { withTimezone: true }).notNull(),
    featureVersion: varchar('feature_version', { length: 64 }).notNull(),
    featureHash: varchar('feature_hash', { length: 71 }).notNull(),
    configurationHash: varchar('configuration_hash', { length: 71 }).notNull(),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pairTimeIndex: index('scanner_feature_snapshots_pair_time_idx')
      .on(table.pair, table.marketEventTime),
  })
);

export const scannerCandidates = pgTable(
  'scanner_candidates',
  {
    candidateId: uuid('candidate_id').primaryKey(),
    snapshotId: uuid('snapshot_id').notNull()
      .references(() => scannerFeatureSnapshots.snapshotId),
    strategyRunId: uuid('strategy_run_id').notNull(),
    pair: varchar('pair', { length: 12 }).notNull(),
    source: varchar('source', { length: 12 }).notNull().default('BACKTEST'),
    deploymentId: uuid('deployment_id').notNull()
      .default('00000000-0000-4000-8000-000000000000')
      .references(() => deploymentGenerations.deploymentId),
    securityGeneration: bigint('security_generation', { mode: 'number' }).notNull().default(0),
    marketGeneration: bigint('market_generation', { mode: 'number' }).notNull().default(0),
    memoryGeneration: bigint('memory_generation', { mode: 'number' }).notNull().default(0),
    side: varchar('side', { length: 4 }).notNull(),
    setupType: varchar('setup_type', { length: 40 }).notNull(),
    lifecycleState: varchar('lifecycle_state', { length: 24 }).notNull(),
    deterministicScore: numeric('deterministic_score', { precision: 10, scale: 6 }).notNull(),
    finalScore: numeric('final_score', { precision: 10, scale: 4 }),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    intentCreated: boolean('intent_created').notNull().default(false),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    snapshotIndex: index('scanner_candidates_snapshot_idx').on(table.snapshotId),
    setupTimeIndex: index('scanner_candidates_setup_time_idx')
      .on(table.setupType, table.detectedAt),
  })
);

export const scannerCandidateEvents = pgTable(
  'scanner_candidate_events',
  {
    eventId: uuid('event_id').primaryKey(),
    candidateId: uuid('candidate_id').notNull().references(() => scannerCandidates.candidateId),
    state: varchar('state', { length: 24 }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    correlationId: uuid('correlation_id').notNull(),
    causationId: uuid('causation_id'),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    candidateTimeIndex: index('scanner_candidate_events_candidate_time_idx')
      .on(table.candidateId, table.occurredAt),
  })
);

export const scannerCandidateLocks = pgTable(
  'scanner_candidate_locks',
  {
    opportunityKey: text('opportunity_key').primaryKey(),
    candidateId: uuid('candidate_id').notNull().references(() => scannerCandidates.candidateId),
    lockedAt: timestamp('locked_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    expiryIndex: index('scanner_candidate_locks_expiry_idx').on(table.expiresAt),
  })
);

export const scannerCandidatePredictions = pgTable(
  'scanner_candidate_predictions',
  {
    predictionId: uuid('prediction_id').primaryKey(),
    candidateId: uuid('candidate_id').notNull().references(() => scannerCandidates.candidateId),
    modelVersion: varchar('model_version', { length: 64 }).notNull(),
    embeddingVersion: varchar('embedding_version', { length: 64 }).notNull(),
    retrievalMode: varchar('retrieval_mode', { length: 32 }).notNull(),
    readMode: varchar('read_mode', { length: 16 }).notNull(),
    effectiveSampleSize: real('effective_sample_size').notNull(),
    pTarget: real('p_target').notNull(),
    pStop: real('p_stop').notNull(),
    pProfitable: real('p_profitable').notNull(),
    expectedNetR: real('expected_net_r').notNull(),
    expectedMfeR: real('expected_mfe_r').notNull(),
    expectedMaeR: real('expected_mae_r').notNull(),
    expectedHoldingMinutes: real('expected_holding_minutes').notNull(),
    novelty: real('novelty').notNull(),
    confidence: real('confidence').notNull(),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    candidateModelUnique: uniqueIndex('scanner_candidate_predictions_candidate_model_idx')
      .on(table.candidateId, table.modelVersion),
    calibrationIndex: index('scanner_candidate_predictions_calibration_idx')
      .on(table.modelVersion, table.decidedAt),
  })
);

export const scannerCandidateOutcomes = pgTable(
  'scanner_candidate_outcomes',
  {
    outcomeId: uuid('outcome_id').primaryKey(),
    candidateId: uuid('candidate_id').notNull().references(() => scannerCandidates.candidateId),
    outcomeType: varchar('outcome_type', { length: 20 }).notNull(),
    source: varchar('source', { length: 12 }).notNull(),
    label: varchar('label', { length: 32 }).notNull(),
    netReturnR: real('net_return_r').notNull(),
    maximumFavorableExcursionR: real('maximum_favorable_excursion_r').notNull(),
    maximumAdverseExcursionR: real('maximum_adverse_excursion_r').notNull(),
    holdingMinutes: real('holding_minutes').notNull(),
    targetBeforeStop: boolean('target_before_stop').notNull(),
    stopBeforeTarget: boolean('stop_before_target').notNull(),
    labelDefinitionVersion: varchar('label_definition_version', { length: 64 }).notNull(),
    executionModelVersion: varchar('execution_model_version', { length: 64 }).notNull(),
    outcomeKnownAt: timestamp('outcome_known_at', { withTimezone: true }).notNull(),
    indexState: varchar('index_state', { length: 16 }).notNull().default('PENDING'),
    indexedAt: timestamp('indexed_at', { withTimezone: true }),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    candidateLabelUnique: uniqueIndex('scanner_candidate_outcomes_candidate_label_idx')
      .on(table.candidateId, table.outcomeType, table.labelDefinitionVersion),
    pendingIndex: index('scanner_candidate_outcomes_pending_idx')
      .on(table.indexState, table.outcomeKnownAt),
  })
);

export const adaptivePolicyEnvelopes = pgTable(
  'adaptive_policy_envelopes',
  {
    envelopeVersion: varchar('envelope_version', { length: 64 }).primaryKey(),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }
);

export const adaptivePolicies = pgTable(
  'adaptive_policies',
  {
    policyId: uuid('policy_id').primaryKey(),
    parentPolicyId: uuid('parent_policy_id'),
    envelopeVersion: varchar('envelope_version', { length: 64 }).notNull()
      .references(() => adaptivePolicyEnvelopes.envelopeVersion),
    setupType: varchar('setup_type', { length: 40 }).notNull(),
    pairGroup: varchar('pair_group', { length: 40 }).notNull(),
    status: varchar('status', { length: 24 }).notNull(),
    policyHash: varchar('policy_hash', { length: 71 }).notNull(),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    segmentIndex: index('adaptive_policies_segment_idx')
      .on(table.setupType, table.pairGroup, table.createdAt),
  })
);

export const adaptivePolicyExperiments = pgTable(
  'adaptive_policy_experiments',
  {
    experimentId: uuid('experiment_id').primaryKey(),
    championPolicyId: uuid('champion_policy_id').notNull()
      .references(() => adaptivePolicies.policyId),
    challengerPolicyId: uuid('challenger_policy_id').notNull()
      .references(() => adaptivePolicies.policyId),
    evidenceWindowStart: timestamp('evidence_window_start', { withTimezone: true }).notNull(),
    evidenceWindowEnd: timestamp('evidence_window_end', { withTimezone: true }).notNull(),
    validationPayload: jsonb('validation_payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    challengerIndex: index('adaptive_policy_experiments_challenger_idx')
      .on(table.challengerPolicyId, table.createdAt),
  })
);

export const adaptivePolicyPromotions = pgTable(
  'adaptive_policy_promotions',
  {
    promotionId: uuid('promotion_id').primaryKey(),
    policyId: uuid('policy_id').notNull().references(() => adaptivePolicies.policyId),
    replacedPolicyId: uuid('replaced_policy_id'),
    environment: varchar('environment', { length: 20 }).notNull(),
    action: varchar('action', { length: 16 }).notNull(),
    fromStatus: varchar('from_status', { length: 24 }).notNull(),
    toStatus: varchar('to_status', { length: 24 }).notNull(),
    reason: text('reason').notNull(),
    validationHash: varchar('validation_hash', { length: 71 }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    environmentTimeIndex: index('adaptive_policy_promotions_environment_time_idx')
      .on(table.environment, table.occurredAt),
  })
);

export const publishedAdaptivePolicies = pgTable(
  'published_adaptive_policies',
  {
    publicationId: uuid('publication_id').primaryKey(),
    policyId: uuid('policy_id').notNull(),
    policyHash: varchar('policy_hash', { length: 71 }).notNull(),
    signature: text('signature').notNull(),
    environment: varchar('environment', { length: 20 }).notNull(),
    envelopeVersion: varchar('envelope_version', { length: 64 }).notNull(),
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    environmentEffectiveIndex: index('published_adaptive_policies_environment_effective_idx')
      .on(table.environment, table.effectiveAt),
  })
);

export const opportunityOutcomes = pgTable(
  'opportunity_outcomes',
  {
    outcomeId: uuid('outcome_id').primaryKey(),
    signalId: uuid('signal_id').notNull().references(() => opportunitySnapshots.signalId),
    executionId: text('execution_id'),
    patternDocumentId: text('pattern_document_id'),
    experienceSource: varchar('experience_source', { length: 12 }),
    executed: boolean('executed'),
    actualExecution: boolean('actual_execution'),
    liveAuthority: real('live_authority'),
    outcomeType: varchar('outcome_type', { length: 20 }).notNull(),
    label: varchar('label', { length: 32 }).notNull(),
    grossReturnR: numeric('gross_return_r', { precision: 16, scale: 8 }).notNull(),
    netReturnR: numeric('net_return_r', { precision: 16, scale: 8 }).notNull(),
    grossPips: numeric('gross_pips', { precision: 16, scale: 8 }).notNull(),
    netProfitUsd: numeric('net_profit_usd', { precision: 16, scale: 4 }).notNull(),
    maximumFavorableExcursionR: numeric('maximum_favorable_excursion_r', { precision: 16, scale: 8 }),
    maximumAdverseExcursionR: numeric('maximum_adverse_excursion_r', { precision: 16, scale: 8 }),
    labelDefinitionVersion: varchar('label_definition_version', { length: 32 }).notNull(),
    executionModelVersion: varchar('execution_model_version', { length: 32 }),
    evaluationClosedAt: timestamp('evaluation_closed_at', { withTimezone: true }).notNull(),
    outcomeKnownAt: timestamp('outcome_known_at', { withTimezone: true }).notNull(),
    indexState: varchar('index_state', { length: 16 }).notNull().default('PENDING'),
    indexedAt: timestamp('indexed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    uniqueLabel: uniqueIndex('opportunity_outcomes_signal_definition_idx')
      .on(table.signalId, table.outcomeType, table.labelDefinitionVersion),
    pendingIndex: index('opportunity_outcomes_pending_idx').on(table.indexState, table.outcomeKnownAt),
  })
);

export const activeMemoryCatalog = pgTable(
  'active_memory_catalog',
  {
    experienceId: uuid('experience_id').primaryKey(),
    outcomeId: uuid('outcome_id').references(() => opportunityOutcomes.outcomeId),
    scannerOutcomeId: uuid('scanner_outcome_id').references(() => scannerCandidateOutcomes.outcomeId),
    chromaId: text('chroma_id').notNull().unique(),
    pair: varchar('pair', { length: 6 }).notNull(),
    featureVersion: varchar('feature_version', { length: 64 }).notNull(),
    embeddingVersion: varchar('embedding_version', { length: 64 }).notNull(),
    informationValue: real('information_value').notNull(),
    retrievalCount: bigint('retrieval_count', { mode: 'number' }).notNull().default(0),
    protectedMemory: boolean('protected_memory').notNull().default(false),
    state: varchar('state', { length: 20 }).notNull().default('ACTIVE'),
    archiveObject: text('archive_object'),
    archiveSha256: varchar('archive_sha256', { length: 64 }),
    selectedAt: timestamp('selected_at', { withTimezone: true }).notNull().defaultNow(),
    lastRetrievedAt: timestamp('last_retrieved_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    removedFromChromaAt: timestamp('removed_from_chroma_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    budgetIndex: index('active_memory_catalog_budget_idx')
      .on(table.state, table.pair, table.informationValue),
  })
);

export const strategyBackfillCheckpoints = pgTable(
  'strategy_backfill_checkpoints',
  {
    jobName: varchar('job_name', { length: 64 }).primaryKey(),
    lastCreatedAt: timestamp('last_created_at', { withTimezone: true }),
    lastOutcomeId: uuid('last_outcome_id'),
    processedCount: bigint('processed_count', { mode: 'number' }).notNull().default(0),
    state: varchar('state', { length: 16 }).notNull().default('READY'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  }
);
