import { describe, expect, test } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import {
  assessDatabaseTakeover,
  collectDatabaseTakeoverSnapshot,
  type DatabaseTakeoverSnapshot,
} from '../src/scripts/validate-database-takeover';

function snapshot(overrides: Partial<DatabaseTakeoverSnapshot> = {}): DatabaseTakeoverSnapshot {
  return {
    tables: {
      intent_reservations: { columnsHash: 'columns', rowCount: 2, rowsHash: 'rows' },
      intent_ownership_transfers: { columnsHash: 'audit-columns', rowCount: 1, rowsHash: 'audit' },
    },
    catalogHash: 'catalog',
    sequenceHash: 'sequences',
    activeLegacyIntentOwners: 0,
    historicalLegacyIntentOwners: 1,
    ownershipTransferAudits: 1,
    activePaperSelectors: 0,
    ...overrides,
  };
}

describe('database takeover gate', () => {
  test('collects active ownership, historical lineage, paper selectors, and catalog state', async () => {
    const client = new PGlite();
    try {
      await client.exec(`
        CREATE TYPE mode_kind AS ENUM ('BACKTEST', 'PAPER', 'LIVE');
        CREATE TABLE intent_reservations (
          id SERIAL PRIMARY KEY,
          execution_owner_id TEXT NOT NULL,
          state TEXT NOT NULL,
          mode mode_kind NOT NULL
        );
        CREATE TABLE intent_ownership_transfers (transfer_id UUID PRIMARY KEY);
        CREATE FUNCTION reject_delete() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'immutable';
        END;
        $$;
        CREATE TRIGGER immutable_intent
          BEFORE DELETE ON intent_reservations
          FOR EACH ROW EXECUTE FUNCTION reject_delete();
        INSERT INTO intent_reservations (execution_owner_id, state, mode) VALUES
          ('LEGACY_PAPER_EXECUTOR', 'WORKING', 'LIVE'),
          ('LEGACY_PAPER_EXECUTOR', 'CLOSED', 'LIVE'),
          ('LIVE_EXECUTION_COORDINATOR', 'CLOSED', 'PAPER');
        INSERT INTO intent_ownership_transfers VALUES
          ('11111111-1111-4111-8111-111111111111');
      `);

      const collected = await collectDatabaseTakeoverSnapshot(client);
      expect(collected.activeLegacyIntentOwners).toBe(1);
      expect(collected.historicalLegacyIntentOwners).toBe(1);
      expect(collected.ownershipTransferAudits).toBe(1);
      expect(collected.activePaperSelectors).toBe(1);
      expect(collected.tables.intent_reservations.rowCount).toBe(3);
      expect(collected.catalogHash).not.toBe('');
      expect(collected.sequenceHash).not.toBe('');
    } finally {
      await client.close();
    }
  });

  test('accepts exact parity with no active legacy or paper ownership', () => {
    expect(assessDatabaseTakeover(snapshot(), snapshot())).toEqual({ ready: true, errors: [] });
  });

  test('blocks retirement on data drift or active legacy ownership', () => {
    const report = assessDatabaseTakeover(
      snapshot({ activeLegacyIntentOwners: 1 }),
      snapshot({
        tables: {
          intent_reservations: { columnsHash: 'columns', rowCount: 1, rowsHash: 'different' },
        },
      })
    );
    expect(report.ready).toBe(false);
    expect(report.errors).toContain('Active LEGACY_PAPER_EXECUTOR intent ownership remains');
    expect(report.errors).toContain('Source and target public table sets differ');
    expect(report.errors).toContain('intent_reservations: row counts differ');
    expect(report.errors).toContain('intent_reservations: row contents differ');
  });

  test('preserves historical terminal ownership and transfer audit parity', () => {
    const report = assessDatabaseTakeover(
      snapshot(),
      snapshot({ historicalLegacyIntentOwners: 0, ownershipTransferAudits: 0 })
    );
    expect(report.ready).toBe(false);
    expect(report.errors).toContain('Historical terminal intent ownership lineage differs');
    expect(report.errors).toContain('Intent ownership transfer audit counts differ');
  });

  test('blocks retirement when behavioral catalog or sequence state differs', () => {
    const report = assessDatabaseTakeover(
      snapshot(),
      snapshot({ catalogHash: 'different', sequenceHash: 'different' })
    );
    expect(report.ready).toBe(false);
    expect(report.errors).toContain('Constraints, indexes, triggers, functions, or enums differ');
    expect(report.errors).toContain('Sequence definitions or values differ');
  });
});