# Intent Ownership Cutover

This procedure transfers existing nonterminal LIVE intents from
`LEGACY_PAPER_EXECUTOR` to `LIVE_EXECUTION_COORDINATOR`. The legacy name is a
source ownership identifier only. Broker paper trading is not used.

Do not apply this procedure while order transmission is enabled. Do not retry
an ambiguous adoption request, recreate an intent, change `intent_payload`, or
submit an order during cutover.

## Preconditions

1. Back up the database and record the deployed commit and migration ledger.
2. Confirm `IBKR_TRADING_ENABLED=false` in the backend process environment.
3. Apply migration `0015_intent_execution_ownership.sql` once through the
   normal migration runner. Do not restart or enable transmission.
4. Confirm the durable environment is `LIVE` and the irreversible LIVE boundary
   has been crossed.
5. Connect only the approved LIVE account. Complete positions and open-order
   reconciliation for the same epoch, synchronize `nextValidId`, resolve all
   callback gaps and open-order mismatches, and prove the cancellation path is
   healthy.
6. Set a short-lived, high-entropy `INTENT_OWNERSHIP_TRANSFER_TOKEN` only for
   the cutover window. Keep it outside shell history and logs.

## Inventory

Run these read-only queries for the approved account and retain the output:

```sql
SELECT state, execution_owner_id, count(*)
FROM intent_reservations
WHERE account_id = :'account_id' AND mode = 'LIVE'
GROUP BY state, execution_owner_id
ORDER BY execution_owner_id, state;

SELECT intent_id, state, version, execution_attempt_id, broker_order_id,
       take_profit_order_id, protective_stop_order_id, permanent_id, order_ref,
       md5(intent_payload::text) AS payload_hash
FROM intent_reservations
WHERE account_id = :'account_id'
  AND mode = 'LIVE'
  AND execution_owner_id = 'LEGACY_PAPER_EXECUTOR'
  AND state NOT IN ('CLOSED', 'CANCELLED', 'REJECTED', 'UNRESOLVED')
ORDER BY intent_id;
```

Stop if any broker order cannot be matched to exactly one durable intent.
`UNKNOWN` and `RECONCILING` intents transfer as-is and must never be submitted
again automatically.

## Adopt Once

With the reconciled backend running and transmission still disabled, invoke:

```bash
curl --fail-with-body --request POST \
  --header "content-type: application/json" \
  --header "x-intent-ownership-transfer-token: $INTENT_OWNERSHIP_TRANSFER_TOKEN" \
  --data '{"accountId":"U-LIVE","instrument":"EUR/USD","confirmation":"ADOPT LEGACY NONTERMINAL INTENTS"}' \
  http://127.0.0.1:$PORT/api/internal/intent-ownership/adopt
```

Replace `U-LIVE`, `EUR/USD`, and `$PORT` with the approved values. The endpoint
returns 404 without the dedicated capability. It rejects enabled transmission,
the wrong account class or account, incomplete reconciliation, unsynchronized
order IDs, callback gaps, and an unhealthy cancellation path.

## Verify Before Retirement

1. Compare the inventory rows with the transferred rows. Intent ID, state,
   version, immutable payload hash, execution attempt ID, and all broker IDs
   must be identical.
2. Verify each transferred row has owner `LIVE_EXECUTION_COORDINATOR`, previous
   owner `LEGACY_PAPER_EXECUTOR`, generation `1`, and exactly one matching row in
   `intent_ownership_transfers`.
3. Verify no nonterminal intent remains with the legacy owner:

```sql
SELECT count(*) AS orphan_count
FROM intent_reservations
WHERE account_id = :'account_id'
  AND mode = 'LIVE'
  AND execution_owner_id = 'LEGACY_PAPER_EXECUTOR'
  AND state NOT IN ('CLOSED', 'CANCELLED', 'REJECTED', 'UNRESOLVED');
```

4. Repeat broker reconciliation and confirm every working broker order and
   position remains represented by its transferred intent.
5. Remove `INTENT_OWNERSHIP_TRANSFER_TOKEN` and restart only through the normal
   controlled deployment process. Keep transmission disabled.
6. Retire the legacy owner only after `orphan_count = 0`, audit cardinality
   matches the adoption response, and post-transfer reconciliation is complete.

On any mismatch, keep transmission disabled and both owner implementations
available for diagnosis. Do not reverse ownership, delete audit rows, or
resubmit ambiguous intents.