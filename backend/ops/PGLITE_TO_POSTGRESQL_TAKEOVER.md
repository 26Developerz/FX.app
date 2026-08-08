# PGlite to PostgreSQL Takeover

PostgreSQL may take over only after the updated backend has run against PGlite,
all active execution ownership has moved to `LIVE_EXECUTION_COORDINATOR`, and an
offline parity check proves that PostgreSQL contains the same durable state and
behavioral schema. Broker paper trading is not part of this procedure.

Do not delete, rename, or detach `pglite-data` during preparation. Do not set
`DATABASE_URL` on the running backend until the target has passed the offline
takeover gate. Keep `IBKR_TRADING_ENABLED=false` throughout the migration and
rollback window.

## Ownership Meanings

- `execution_owner_id = 'LEGACY_PAPER_EXECUTOR'` on a nonterminal intent is an
  active ownership blocker and must be adopted before data transfer.
- The same value on a terminal intent is historical provenance. It is copied
  unchanged and is not an active executor.
- `previous_execution_owner_id = 'LEGACY_PAPER_EXECUTOR'` and rows in
  `intent_ownership_transfers` are immutable transfer evidence. They must remain.
- Historical column names such as `paper_risk_usd` are storage compatibility
  names, not runtime ownership. The application maps that column to
  `liveRiskUsd`; renaming it during takeover would change the schema contract.
- Values containing `PAPER` in active mode, environment, or status columns are
  blockers. Schema history and audit text are not active ownership.

## Required Order

1. Back up source, PGlite, runtime state, Chroma, and the migration evidence.
2. Deploy the updated software while it still targets PGlite and transmission
   remains disabled.
3. Apply migration `0015_intent_execution_ownership.sql` to PGlite through a
   reviewed maintenance operation. The normal framework migration runner does
   not apply files under `src/db/migrations`; do not assume it applied `0015`.
4. Reconcile the approved LIVE account completely, then invoke the guarded
   ownership adoption documented in `INTENT_OWNERSHIP_CUTOVER.md`.
5. Prove the source has zero nonterminal `LEGACY_PAPER_EXECUTOR` rows and zero
   active PAPER mode, environment, or status values. Preserve terminal lineage
   and transfer audit rows.
6. Stop every PGlite writer. Confirm no process has an open descriptor beneath
   `pglite-data`, then make an immutable source backup.
7. Build an empty PostgreSQL target from the reviewed schema and applied
   migration set. Copy every public table, sequence value, constraint, index,
   trigger, function, enum, authentication row, runtime state row, intent,
   execution, learning record, and audit row in one controlled migration window.
8. Run the offline takeover gate:

   ```bash
   DATABASE_PATH=/opt/samsonmutuafx/backend/pglite-data \
   DATABASE_URL="$DATABASE_URL" \
   IBKR_TRADING_ENABLED=false \
   bun run db:validate-takeover
   ```

   The command refuses to open PGlite while another process owns it. It requires
   identical public table sets, column definitions, row counts, deterministic
   row content hashes, constraints, indexes, triggers, functions, enum values,
   sequence state, terminal legacy lineage, and transfer audit counts. It also
   requires zero active legacy owners and zero active PAPER selectors on both
   databases.
9. Only after `ready: true`, configure the backend process with `DATABASE_URL`
   and restart it through the controlled deployment path. Do not enable order
   transmission.
10. Verify backend health, authentication, durable environment state, broker
    reconciliation, intent ownership, callback processing, cancellation, and
    all worker connections against PostgreSQL.
11. Keep the untouched PGlite backup as rollback authority until a separately
    approved retention period ends. Retirement means removing it from runtime
    selection first; physical deletion is a later operation.

## Hard Stops

Do not retire PGlite if any of these are true:

- PostgreSQL is absent, unreachable, or lacks a dedicated credential.
- The backend or a worker still has PGlite descriptors open during validation.
- `0015` is not present on both databases.
- Any nonterminal intent has owner `LEGACY_PAPER_EXECUTOR`.
- Any active mode, environment, or status contains `PAPER`.
- A table, row, sequence, trigger, function, enum, constraint, index, or audit
  count differs.
- The LIVE environment boundary or authority differs.
- A working broker order cannot be matched to exactly one durable intent.
- The cancellation path is unhealthy or callback reconciliation is incomplete.
- Transmission is enabled.

On failure, leave PostgreSQL unselected, restore PGlite writer ownership, and do
not retry ambiguous broker submissions.