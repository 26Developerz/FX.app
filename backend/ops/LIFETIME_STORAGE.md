# Lifetime Storage Operations

## Ownership

- PostgreSQL is the complete authoritative record for candidates, events, intents, fills,
  outcomes, aggregates, archive manifests, and Chroma membership state. Do not prune
  authoritative trading rows to relieve VM pressure.
- Chroma is bounded retrieval memory on persistent POSIX storage. Never place its active
  database on GCS or GCS FUSE.
- Redis is short-lived working memory. Production must configure `maxmemory` between zero
  and 1 GiB and `maxmemory-policy noeviction`; startup validation fails closed otherwise.
- GCS stores immutable exports, backtest artifacts, logs, backups, and Chroma rebuild data.
  It is not a filesystem for PostgreSQL, Redis, or active Chroma.

## Active Memory Budgets

- Pair soft cap: 5,000 vectors.
- Global soft cap: 100,000 vectors.
- Initial global hard cap: 120,000 vectors.
- Protect actual LIVE, rare setup/regime, extreme MFE/MAE, and anomalous execution memories.
- Compact by information value and setup representation, not age alone.
- Chroma deletion requires an `ARCHIVED` catalog row with a verified object and SHA-256.

Exact-pair retrieval runs first. Compatible family fallback uses scalar family flags because
the deployed Chroma metadata contract is scalar. Feature and embedding versions define the
collection boundary. Existing strategy-pattern and structural collections use incompatible
embeddings and must be migrated through PostgreSQL/GCS rebuild artifacts, never merged in place.

## Evacuation Order

1. Stream an immutable export without deleting PostgreSQL rows.
2. Compute local byte size and SHA-256.
3. Upload with size and SHA-256 object metadata.
4. Read remote metadata and require an exact match.
5. Mark `storage_archive_manifests` as `VERIFIED`.
6. Delete a disposable local copy only when `DELETE_VERIFIED_LOCAL_ARCHIVES=true`.

Local deletion remains disabled by default. Never delete an active database, active Chroma,
deployment artifact, unverified archive, or unuploaded backtest.

The application runs the export-and-upload sweep daily at 04:00 America/New_York by default.
Override with `GCS_ARCHIVE_CRON`, `GCS_ARCHIVE_TIMEZONE`, and `ARCHIVE_RETENTION_DAYS`. The
export preserves PostgreSQL rows; repeated immutable exports trade GCS capacity for complete
history until partition-aware incremental exports are introduced.

## Pressure Gate

Run `npm run vm:pressure` before a local backtest. Exit code 2 blocks new local backtests when
disk utilization is at least 80% or available memory is at most 15%. Prefer a separate backtest
worker that streams only required GCS partitions. Pressure response is evacuation and workload
gating, never deletion of authoritative stores.

No migration, cloud lifecycle rule, Redis configuration, systemd timer, or PM2 change is
applied by this repository change. Apply those through the normal reviewed operations process.