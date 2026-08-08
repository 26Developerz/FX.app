import { and, eq, sql } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';

export type TradingEnvironment = 'BACKTEST' | 'LIVE';

export interface TradingEnvironmentState {
  environment: TradingEnvironment;
  liveBoundaryCrossed: boolean;
  liveAuthority: number;
  firstEnteredLiveAt?: string;
  authorityUpdatedAt?: string;
}

function assertLiveAuthority(liveAuthority: number): void {
  if (!Number.isFinite(liveAuthority) || liveAuthority < 0 || liveAuthority > 1) {
    throw new Error('Live authority must be between zero and one.');
  }
}

export class TradingEnvironmentManager {
  constructor(private readonly database: App['db']) {}

  async getState(): Promise<TradingEnvironmentState> {
    const rows = await this.database
      .select()
      .from(schema.tradingEnvironmentState)
      .where(eq(schema.tradingEnvironmentState.id, 1))
      .limit(1);
    const row = rows[0];
    if (!row) throw new Error('Trading environment state is not initialized.');
    if (row.environment !== 'BACKTEST' && row.environment !== 'LIVE') {
      throw new Error('Trading environment state is invalid.');
    }
    return Object.freeze({
      environment: row.environment,
      liveBoundaryCrossed: row.liveBoundaryCrossed,
      liveAuthority: row.liveAuthority,
      ...(row.firstEnteredLiveAt
        ? { firstEnteredLiveAt: row.firstEnteredLiveAt.toISOString() }
        : {}),
      ...(row.authorityUpdatedAt
        ? { authorityUpdatedAt: row.authorityUpdatedAt.toISOString() }
        : {}),
    });
  }

  async enterLive(now = new Date()): Promise<TradingEnvironmentState> {
    await this.database
      .update(schema.tradingEnvironmentState)
      .set({
        environment: 'LIVE',
        liveBoundaryCrossed: true,
        liveAuthority: sql`CASE
          WHEN ${schema.tradingEnvironmentState.environment} = 'LIVE'
          THEN ${schema.tradingEnvironmentState.liveAuthority}
          ELSE 0
        END`,
        firstEnteredLiveAt: sql`COALESCE(${schema.tradingEnvironmentState.firstEnteredLiveAt}, ${now})`,
        authorityUpdatedAt: sql`CASE
          WHEN ${schema.tradingEnvironmentState.environment} = 'LIVE'
          THEN ${schema.tradingEnvironmentState.authorityUpdatedAt}
          ELSE ${now}
        END`,
        updatedAt: now,
      })
      .where(eq(schema.tradingEnvironmentState.id, 1));
    return this.getState();
  }

  async setLiveAuthority(
    liveAuthority: number,
    now = new Date()
  ): Promise<TradingEnvironmentState> {
    assertLiveAuthority(liveAuthority);
    const updated = await this.database
      .update(schema.tradingEnvironmentState)
      .set({ liveAuthority, authorityUpdatedAt: now, updatedAt: now })
      .where(and(
        eq(schema.tradingEnvironmentState.id, 1),
        eq(schema.tradingEnvironmentState.environment, 'LIVE'),
        eq(schema.tradingEnvironmentState.liveBoundaryCrossed, true)
      ))
      .returning({ id: schema.tradingEnvironmentState.id });
    if (updated.length === 0) {
      throw new Error('Live authority can only change after entering LIVE.');
    }
    return this.getState();
  }

  async setEnvironment(
    environment: TradingEnvironment,
    now = new Date()
  ): Promise<TradingEnvironmentState> {
    if (environment === 'LIVE') return this.enterLive(now);
    const updated = await this.database
      .update(schema.tradingEnvironmentState)
      .set({ environment: 'BACKTEST', updatedAt: now })
      .where(and(
        eq(schema.tradingEnvironmentState.id, 1),
        eq(schema.tradingEnvironmentState.liveBoundaryCrossed, false)
      ))
      .returning({ id: schema.tradingEnvironmentState.id });
    if (updated.length === 0) {
      throw new Error('LIVE environment cannot regress to BACKTEST.');
    }
    return this.getState();
  }
}