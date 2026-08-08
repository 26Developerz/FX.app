import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import {
  DurableIntentStore,
  LEGACY_PAPER_EXECUTION_OWNER,
  LIVE_EXECUTION_OWNER,
  assertIntentTransition,
} from '../src/services/durable-intent-store';

describe('durable intent state transitions', () => {
  test('routes submission timeout through reconciliation only', () => {
    expect(() => assertIntentTransition('SUBMITTING', 'UNKNOWN')).not.toThrow();
    expect(() => assertIntentTransition('UNKNOWN', 'RECONCILING')).not.toThrow();
    expect(() => assertIntentTransition('RECONCILING', 'BROKER_ACKNOWLEDGED')).not.toThrow();
    expect(() => assertIntentTransition('UNKNOWN', 'BROKER_ACKNOWLEDGED'))
      .toThrow('Invalid intent transition');
    expect(() => assertIntentTransition('UNKNOWN', 'SUBMITTING')).toThrow('Invalid intent transition');
  });

  test('separates broker acknowledgement from working, protection, and closure', () => {
    expect(() => assertIntentTransition('SUBMITTING', 'BROKER_ACKNOWLEDGED')).not.toThrow();
    expect(() => assertIntentTransition('BROKER_ACKNOWLEDGED', 'WORKING')).not.toThrow();
    expect(() => assertIntentTransition('WORKING', 'PARTIALLY_FILLED')).not.toThrow();
    expect(() => assertIntentTransition('PARTIALLY_FILLED', 'FILLED')).not.toThrow();
    expect(() => assertIntentTransition('FILLED', 'EXIT_PROTECTION_CONFIRMED')).not.toThrow();
    expect(() => assertIntentTransition('EXIT_PROTECTION_CONFIRMED', 'CLOSED')).not.toThrow();
  });

  test('does not reopen terminal intents', () => {
    expect(() => assertIntentTransition('CLOSED', 'SUBMITTING')).toThrow('Invalid intent transition');
    expect(() => assertIntentTransition('REJECTED', 'RESERVED')).toThrow('Invalid intent transition');
  });

  test('uses explicit owner identities for one-time legacy adoption', () => {
    expect(LEGACY_PAPER_EXECUTION_OWNER).not.toBe(LIVE_EXECUTION_OWNER);
    expect(LEGACY_PAPER_EXECUTION_OWNER).toBe('LEGACY_PAPER_EXECUTOR');
    expect(LIVE_EXECUTION_OWNER).toBe('LIVE_EXECUTION_COORDINATOR');
  });

  test('adopts nonterminal rows without changing intent or broker lineage', async () => {
    const client = new PGlite();
    try {
      await client.exec(`
        CREATE TABLE intent_reservations (
          account_id TEXT NOT NULL,
          mode VARCHAR(16) NOT NULL,
          intent_id UUID NOT NULL,
          intent_payload JSONB,
          state VARCHAR(32) NOT NULL,
          execution_attempt_id TEXT,
          broker_order_id TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (account_id, mode, intent_id)
        );
      `);
      await client.exec(await readFile(
        new URL('../src/db/migrations/0015_intent_execution_ownership.sql', import.meta.url),
        'utf8'
      ));
      const payload = {
        intentId: '11111111-1111-4111-8111-111111111111',
        pair: 'EUR/USD',
        side: 'BUY',
      };
      await client.query(`
        INSERT INTO intent_reservations (
          account_id, mode, intent_id, intent_payload, state,
          execution_attempt_id, broker_order_id, version
        ) VALUES
          ('U-LIVE', 'LIVE', '11111111-1111-4111-8111-111111111111', $1, 'UNKNOWN',
           'attempt-1', '7001', 7),
          ('U-LIVE', 'LIVE', '22222222-2222-4222-8222-222222222222', $2, 'CLOSED',
           'attempt-2', '7002', 9)
      `, [JSON.stringify(payload), JSON.stringify({ ...payload, intentId: '22222222-2222-4222-8222-222222222222' })]);

      const store = new DurableIntentStore(drizzle(client) as never);
      expect(await store.adoptLegacyNonTerminalIntents('U-LIVE')).toBe(1);
      expect(await store.adoptLegacyNonTerminalIntents('U-LIVE')).toBe(0);

      const rows = await client.query<{
        intent_id: string;
        intent_payload: typeof payload;
        state: string;
        execution_attempt_id: string;
        broker_order_id: string;
        version: number;
        execution_owner_id: string;
        previous_execution_owner_id: string | null;
        ownership_generation: number;
      }>(`SELECT * FROM intent_reservations ORDER BY intent_id`);
      expect(rows.rows[0]).toMatchObject({
        intent_id: payload.intentId,
        intent_payload: payload,
        state: 'UNKNOWN',
        execution_attempt_id: 'attempt-1',
        broker_order_id: '7001',
        version: 7,
        execution_owner_id: LIVE_EXECUTION_OWNER,
        previous_execution_owner_id: LEGACY_PAPER_EXECUTION_OWNER,
        ownership_generation: 1,
      });
      expect(rows.rows[1]).toMatchObject({
        state: 'CLOSED',
        execution_attempt_id: 'attempt-2',
        broker_order_id: '7002',
        version: 9,
        execution_owner_id: LEGACY_PAPER_EXECUTION_OWNER,
        previous_execution_owner_id: null,
        ownership_generation: 0,
      });
      const audit = await client.query('SELECT * FROM intent_ownership_transfers');
      expect(audit.rows).toHaveLength(1);
    } finally {
      await client.close();
    }
  });
});