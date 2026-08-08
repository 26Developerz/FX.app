# BACKTEST to LIVE Architecture

The application has exactly two trading environments:

```text
BACKTEST -> LIVE
            ^
            irreversible
```

BACKTEST uses production-format immutable economics with the seeded,
chronological execution simulator. Existing learning may cross the durable
boundary once; first entry into LIVE always persists `liveAuthority=0`.
Authority may later move anywhere in `[0, 1]`, including back to zero, without
changing environment.

```text
Market/account data
  -> frozen feature snapshot
  -> deterministic strategy and scanner
  -> Chroma evidence and policy
  -> candidate rank and durable lock
  -> candidate-specific reductions and deterministic base risk
  -> liveAuthority quantity scaling
  -> final deeply immutable OrderIntent
  -> durable intent payload and idempotency reservation
  -> broker, release, and capital validation
  -> LIVE authority routing
       0: durable observation audit, no new entry
      >0: scaled quantity, broker/reconciliation/release gates
  -> guarded IBKR bracket executor
  -> statuses, executions, commissions
  -> reconciliation and realized outcome
  -> PostgreSQL authority and Chroma memory
```

## Ownership

| Player | Owns | Cannot do |
|---|---|---|
| Security control plane | HMAC, replay, validation, rate limits | Approve or alter trades |
| Redis | Nonces, limits, previews, bounded transient coordination | Authoritative intent or environment state |
| Strategy/scanner | Candidate detection and proposed economics | Broker submission |
| Chroma adviser | Neutral, bounded reduction, or veto evidence | Increase authority or submit |
| Risk engine | Capital and exposure ceilings | Remove deterministic limits |
| Environment manager | Irreversible boundary and durable authority | Authorize an individual trade |
| Shared pipeline | Authority scaling, immutable reservation, routing, hard gates | Change strategy economics after reservation |
| IBKR executor | Transport of validated immutable bracket orders | Approve strategy or risk |
| Broker-state aggregator | Account, positions, orders, quotes, IDs, health | Infer missing callback truth |
| Reconciliation | Resolve intent-to-broker lifecycle | Blindly retry unknown submissions |
| Cancellation path | Cancel working orders independently | Depend on Chroma or new-entry authority |
| PostgreSQL | Durable source of truth and lineage | Low-latency transient caching |
| Learning/policy workers | Outcomes, challengers, confidence, authority recommendation | Bypass release or broker gates |

No component independently approves a trade. The private release capability is
account-bound, deployment-bound, short-lived, and read from a separately
mounted file. It contains no strategy or profitability logic. Submission requires a valid
strategy candidate, bounded intelligence, deterministic risk approval, durable
reservation, approved LIVE account, healthy reconciled broker state, positive
authority, enabled transmission, and fresh separate release authorization.

## Stable Lineage

The durable production chain is:

```text
strategyRunId -> signalId -> adviceId -> intentId/clientRequestId
  -> executionAttemptId -> brokerOrderId/permId/orderRef
  -> executionId/fillId -> positionLotId
  -> protectionIntentId/protectiveBrokerOrderId
  -> cancellationId/cancellation outcome
  -> closeIntentId/close execution -> realizedOutcomeId
```

Authority-zero decisions preserve candidate, strategy-run, signal, snapshot,
intent, request, and correlation identity for counterfactual labeling.
Cancel, protect, and close actions remain available at `liveAuthority=0`.
Dispatch is never acknowledgement; callbacks drive `ACKNOWLEDGED`, `COMPLETED`,
`UNKNOWN`, and `RECONCILING`. Ambiguous actions are never automatically retried.

## Experience Memory

PostgreSQL and the existing Chroma collections distinguish evidence by facts:

| Source | Executed | Actual execution | Meaning |
|---|---:|---:|---|
| `BACKTEST` | false | false | Seeded simulation/counterfactual |
| `LIVE` | false | false | Real-market observation |
| `LIVE` | true | true | Actual broker execution |

There is one Chroma architecture. LIVE evidence retains `liveAuthority` when available.

## Current Activation State

IBKR's standard socket defaults are product-specific:

| Client | Live | Paper |
|---|---:|---:|
| TWS | `7496` | `7497` |
| IB Gateway | `4001` | `4002` |

The configured value is authoritative because operators may override these
defaults. Port `7497` is the TWS non-live default, not the IB Gateway live
default. Ports never determine application environment or account class.

The production transport, durable coordinator, callback aggregation, and
cancellation primitives exist in source. They are intentionally not activated:

- `IBKR_TRADING_ENABLED=false`
- authority migrations are not applied automatically
- no public order-submission route exists
- the private release capability file is not configured
- controlled live-session transport validation is still required

The approved transport target is a LIVE IB Gateway account; broker paper trading
is not part of this architecture. Account class and account ID are explicit
runtime gates and are never inferred from a port. Intent ownership cutover is a
separate capability-protected operator action documented in
`ops/INTENT_OWNERSHIP_CUTOVER.md`; it runs only with transmission disabled and
does not submit orders. PGlite-to-PostgreSQL takeover is separately gated by
`ops/PGLITE_TO_POSTGRESQL_TAKEOVER.md`; PGlite remains rollback authority until
catalog, row, sequence, and execution-owner parity is proven offline. These are
deployment gates, not additional trading environments.