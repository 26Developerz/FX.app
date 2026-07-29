import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  boolean,
  integer,
  real,
  unique,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { user } from './auth-schema.js';

export const environmentEnum = pgEnum('environment_enum', ['practice', 'live']);
export const directionEnum = pgEnum('direction_enum', ['LONG', 'SHORT']);
export const statusEnum = pgEnum('status_enum', ['open', 'closed', 'cancelled']);
export const signalDirectionEnum = pgEnum('signal_direction_enum', ['LONG', 'SHORT']);
export const marketSessionEnum = pgEnum('market_session_enum', [
  'LONDON',
  'NEW_YORK',
  'ASIAN',
  '24_HOUR_CRYPTO',
]);
export const signalOutcomeEnum = pgEnum('signal_outcome_enum', [
  'WIN',
  'LOSS',
  'PENDING',
]);

export const oandaCredentials = pgTable(
  'oanda_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    apiKey: text('api_key').notNull(),
    accountId: text('account_id').notNull(),
    environment: environmentEnum('environment').notNull().default('practice'),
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

export const tradingSessions = pgTable('trading_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  isRunning: boolean('is_running').notNull().default(false),
  startedAt: timestamp('started_at', { withTimezone: true }),
  stoppedAt: timestamp('stopped_at', { withTimezone: true }),
  totalTrades: integer('total_trades').notNull().default(0),
  winningTrades: integer('winning_trades').notNull().default(0),
  totalPnl: real('total_pnl').notNull().default(0.0),
  selectedPairs: text('selected_pairs'),
  pairsSelectedAt: timestamp('pairs_selected_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const signalHistory = pgTable('signal_history', {
  id: text('id').primaryKey(),
  symbol: text('symbol').notNull(),
  timestamp: timestamp('timestamp', { withTimezone: true }).notNull(),
  session: marketSessionEnum('session').notNull(),
  direction: signalDirectionEnum('direction').notNull(),
  entryPrice: real('entry_price').notNull(),
  stopLoss: real('stop_loss').notNull(),
  takeProfit: real('take_profit').notNull(),
  outcome: signalOutcomeEnum('outcome').notNull().default('PENDING'),
});

export const symbolMetrics = pgTable('symbol_metrics', {
  symbol: text('symbol').primaryKey(),
  totalSignals: integer('total_signals').notNull().default(0),
  winRate: real('win_rate').notNull().default(0.0),
  consecutiveLosses: integer('consecutive_losses').notNull().default(0),
  lastUpdated: timestamp('last_updated', { withTimezone: true }),
});

export const sessionMetrics = pgTable(
  'session_metrics',
  {
    symbol: text('symbol').notNull(),
    session: marketSessionEnum('session').notNull(),
    totalSignals: integer('total_signals').notNull().default(0),
    winRate: real('win_rate').notNull().default(0.0),
    consecutiveLosses: integer('consecutive_losses').notNull().default(0),
    lastUpdated: timestamp('last_updated', { withTimezone: true }),
  },
  (table) => ({
    symbolSessionPrimaryKey: primaryKey({
      columns: [table.symbol, table.session],
    }),
  })
);

export const trades = pgTable('trades', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  signalHistoryId: text('signal_history_id')
    .unique()
    .references(() => signalHistory.id, { onDelete: 'set null' }),
  oandaTradeId: text('oanda_trade_id').notNull(),
  instrument: text('instrument').notNull(),
  direction: directionEnum('direction').notNull(),
  units: real('units').notNull(),
  entryPrice: real('entry_price').notNull(),
  currentPrice: real('current_price'),
  stopLoss: real('stop_loss'),
  takeProfit: real('take_profit'),
  trailingStopDistance: real('trailing_stop_distance'),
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
