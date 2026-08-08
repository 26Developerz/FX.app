# AlgoEdge FX Backend

This is the canonical AlgoEdge FX backend. One Fastify process owns
authentication, market data, the existing EMA/Heikin-Ashi strategy, opportunity
history, risk gates, execution intent state, broker reconciliation, and advisory
memory. BACKTEST and LIVE consume the same economic intent; only historical
simulation or the private live order adapter varies by environment.

The environment sequence is `BACKTEST → LIVE`, and LIVE cannot regress.
PostgreSQL is authoritative for immutable opportunity
snapshots, append-only candidate events, intent reservations, and outcomes.
Chroma is derivative advisory memory: it may abstain, veto, or reduce an
opportunity but cannot submit an order. Redis holds precomputed and expiring
context only.

`POST /api/trading/scanner/opportunities` runs the multi-opportunity scanner
against copied, completed IBKR hourly/five-minute caches and fresh live quotes.
It detects trend continuation, support/resistance interactions, immediate and
pullback breakouts, failed-breakout fades, trend pullbacks, and volatility
expansion. The route writes the shared immutable feature snapshot and every
candidate before ranking or advisory locking. It never constructs an order
intent and always reports `transmissionEnabled: false`.

Trend is graded evidence, not a universal entry gate. Trend continuation keeps
the strict directional rule. The first relaxation applies only to trend
pullbacks and failed-breakout fades: transitional setups remain watch-only
without strong historical evidence, while sufficiently independent positive
evidence may recommend at most `0.5` base risk for a transition or `0.25` for a
strong reversal. Deterministic arm/lock thresholds still apply independently.
No Chroma result can override spread, volatility, structure, pattern,
reward/risk, account, or execution safety checks.

The scanner request path reads only expiring contextual advice already held in
RAM. After the scan snapshot and candidates are durably persisted and lock
attempts finish, pullback/fade contexts are refreshed asynchronously from
Chroma for a future scan. Until episodic opportunity outcomes are indexed with
the complete context and point-in-time `outcomeKnownAtMs`, this path safely
abstains through insufficient evidence.

Adaptive selection policies are bounded by a versioned operator envelope. They
may alter setup-specific scoring, watch/arm/lock thresholds, recommend risk
reduction, or suspend a setup. They cannot relax quote freshness, adverse
slippage, spread ceilings, account/risk limits, idempotency, reconciliation,
kill-switch behavior, or broker authority. Positive Chroma evidence can add at
most five ranking points and cannot increase risk above the deterministic base;
negative evidence can subtract points, reduce size, or veto.

Policy envelopes, policies, experiments, promotions/rollbacks, and publications
are append-only PostgreSQL records. A complete publication is atomically written
to Redis and copied into RAM only after its content hash and HMAC signature are
valid. Failed refresh keeps the previous valid policy or the deterministic
baseline. Use a signing secret separate from broker and live-release secrets.

Long-lived Chroma knowledge is separated into episodic opportunities, setup
performance, policy experiments, regime transitions, operational incidents, and
lifetime summaries. PostgreSQL remains authoritative and these collections must
remain rebuildable derivatives.

The adaptive worker can generate bounded challengers, evaluate multiple
timescales, and detect drift. It does not control the trading environment.
LIVE additionally requires explicit live-release authorization.

Evaluation must compare three frozen variants over identical chronological
folds: A is the legacy strict trend gate, B uses graded trend evidence without
positive Chroma exceptions, and C adds the bounded Chroma-supported pullback
and fade permissions. Report setup-level sample counts, expectancy in R,
drawdown, stop-out rate, false-veto rate, calibration, and regime stability;
never infer promotion from in-sample ranking. No A/B/C performance result is
claimed until authoritative historical outcomes and walk-forward folds exist.

## Target Account

- Broker: Interactive Brokers
- Expected account class: configured explicitly; never inferred from port
- Account: configured in TWS or IB Gateway
- Account type: cash FX
- Currency: USD
- Universe: 7 major pairs and 11 liquid crosses

## Environment

Copy `.env.example` to `.env`. Keep passwords and API keys out of source control.

```dotenv
FERNET_KEY=<base64-encoded-32-byte-key>
IBKR_EXPECTED_ACCOUNT_CLASS=NON_LIVE
IBKR_HOST=127.0.0.1
IBKR_PORT=7497
IBKR_CLIENT_ID=1
IBKR_ACCOUNT=<expected-live-account-id-when-enabled>
IBKR_CONNECTION_TIMEOUT_MS=10000
IBKR_TRADING_ENABLED=false
LIVE_TRADING_ENABLED=false
LIVE_DEPLOYMENT_HASH=<immutable-deployment-hash-when-enabled>
LIVE_RELEASE_CAPABILITY_FILE=<separately-mounted-read-only-json-file>
REDIS_URL=redis://127.0.0.1:6379
CHROMA_URL=http://127.0.0.1:8000
ECONOMIC_CALENDAR_URL=<json-calendar-api-url>
DATABASE_URL=<postgres-connection-url>
ADAPTIVE_POLICY_HMAC_SECRET=<separate-random-policy-signing-secret>
ARCHIVE_DIRECTORY=./historical_archives
GCS_ARCHIVE_BUCKET=
```

`IBKR_PORT` is required and must match the Socket Port shown by TWS or IB
Gateway. Common defaults are TWS live `7496`, TWS non-live `7497`, Gateway live
`4001`, and Gateway non-live `4002`; source never infers environment from port.

Enable API socket clients in TWS or IB Gateway. Broker transmission remains
disabled by configuration and is not exposed through a public route. The IBKR
client contains a guarded production bracket adapter using `placeOrder`, but it
refuses non-LIVE or disabled configuration and waits for broker callbacks before
reporting acknowledgement. Configuring an account alone never grants authority.

Broker startup dispatches two historical snapshots for each configured FX pair:
`1 M` at `1 hour` and `2 D` at `5 mins`, both using `MIDPOINT` and full-session
data. Here `1 M` is the one-month lookback duration, not a one-minute candle.
One-minute historical candles are explicitly rejected. Request IDs `6000`
through `6035` are reserved for this hydration pass.

Production dispatch is paced by 1.5 seconds between each historical request.
Hourly closes and five-minute OHLC bars are exposed through the dedicated
hydration caches. Market-data subscriptions, strategy hydration callbacks, and
the all-ready callback remain gated until all 36 requests complete. The
`@stoqey/ib` package signals completion with the final `historicalData` frame
whose timestamp starts with `finished`; it does not emit `historicalDataEnd`.
Failed or timed-out hydration requests are retried twice. If retries are
exhausted, hydration stops with an explicit broker status error and live market
data remains disabled rather than running with incomplete caches.

Incoming IBKR bid/ask ticks update the in-process quote map immediately and are
mirrored to `ticker:<PAIR>` Redis hashes with a timestamp. Redis operations use
a 500 ms timeout. Midpoint lookup falls back to the in-process bid/ask cache when
Redis is absent or unavailable; no second Redis client or broker boot path is
created.

Execution, commission, and broker-error records continue to use PostgreSQL as
their durable audit ledger. If one of those writes fails, a database-free RAM
fallback retains the newest 500 records and marks broker persistence as failed.
Overflow eviction is logged explicitly. This queue is volatile diagnostic
recovery context, not a replacement for database reconciliation.

Hydrated closes feed a new EMA trend-alignment and Heikin-Ashi pattern advisor.
It queries pair-scoped, trained Chroma matches and may block historically weak
setups. `POST /api/trading/advisor/evaluate` evaluates supplied bars, while
`POST /api/trading/advisor/outcome` records a completed pattern outcome in
Chroma and links it to the broker execution ledger. These endpoints are
advisory and training surfaces; they do not transmit or modify IBKR orders.
Every direct evaluation records a durable candidate event, including no-signal
and Chroma-veto results, so learning data is not biased toward accepted setups.

`POST /api/trading/advisor/execution-preview` combines the latest in-memory IBKR
bid/ask with completed five-minute candles, a 14-period Wilder ATR, EMA/HA/Chroma
assessment, and a 0.5-pip adverse-slippage guard. It returns three LIVE-owned
bracket leg descriptions with `transmit: false` and optionally retains approved
preview context in Redis for 24 hours. `liveEquityUsd` is sizing input. The
caller must provide the `candidateId` of an active durable scanner lock and
`pipValuePerStandardLotUsd` converted for the requested pair. The backend derives
the risk multiplier from the locked candidate and rejects expired, blocked,
pair-mismatched, or side-mismatched candidates; callers cannot select live risk.
The backend does not use the incorrect assumption that every FX pair is worth
$10 per pip in USD.

`POST /api/trading/advisor/market-structure` runs the deterministic structure
classifier directly in the authenticated TypeScript backend. It uses exactly 15
chronological candles split into non-overlapping windows: 8 baseline bars, 4
breakout bars, and 3 validation bars. It reports resistance/support levels,
average range, action bias, and strategy size/target/stop scales. Invalid OHLC
returns `422`; insufficient depth returns `400`. Exhaustion has precedence and
blocks execution previews. Directional scales only apply when the requested action
agrees with the structural bias.

Valid structural profiles are written to the cosine
`ibkr_structural_memory` Chroma collection. The embedded document uses a
z-score-normalized five-close signature; the absolute last close is metadata so
price scale does not dominate shape matching. Successful writes return
`chroma_doc_id`. Invalid and insufficient profiles are not persisted. If Chroma
is disabled or unavailable, deterministic analysis continues and the tracking
ID is `null`. Preview Redis records retain that ID when available.

`GET /api/trading/export-session` exports the passive execution ledger. IBKR
execution and commission events update that ledger, while broker errors are
stored separately. Dynamic trailing-stop recommendations are calculations only
and do not invoke broker APIs.

News-driven signals are disabled. `TODO(IBKR)`: add an approved Interactive
Brokers news function before enabling any news-dependent strategy input.

Approved previews map their existing entry price, quantity, take-profit, and
trailing amount into a shared order intent without recalculation. The unified
pipeline enforces idempotent intent reservation and mode-specific authority.
Executable modes require durable reservation, fresh callback-complete broker
state, matching reconciliation epochs, account allowlisting, risk limits, and
an explicit transmission gate. An ambiguous broker response enters
reconciliation and is not blindly retried. PostgreSQL stores the irreversible
environment boundary and `liveAuthority` in `[0, 1]`. Authority zero records a
LIVE observation without transmitting; positive authority scales the immutable
intent quantity before the guarded IBKR bracket adapter. Autonomous LIVE trading
remains disabled until migrations, private composition, secrets, broker account,
and operational release authorization are separately validated.

Generate `FERNET_KEY` with:

```bash
openssl rand -base64 32
```

Production startup fails when `FERNET_KEY` is absent so encrypted values cannot
be made unreadable by an ephemeral key after restart. `SIGTERM` and `SIGINT`
close the IBKR client and calendar timers before Fastify shuts down.

## Development

```bash
bun install
bun run typecheck
bun run build
```

PM2 provisions loopback-only AOF Redis, Chroma, and the backend from
`ecosystem.config.cjs`. Host-level Linux network tuning is intentionally managed
outside the application repository.

For Compute Engine VM production, create `/opt/samsonmutuafx/.env.production` from
`deployment/.env.production.example`, replace every placeholder, and restrict it
to the service account with mode `0600`. Never place the deployed secrets file
in source control. PM2 writes backend stdout and stderr under
`/opt/samsonmutuafx/logs/` and starts the backend with `LOG_LEVEL=WARN`.

Bare Metal Solution is not a current deployment target. Evaluate it only if
measured virtualization overhead remains a material bottleneck after the VM,
state services, and cross-zone architecture have been separated and tuned.

IBKR account discovery, next-valid order ID, and session synchronization time
are written atomically to `/opt/samsonmutuafx/runtime-state.env` with mode `0600`.
They are operational metrics only; no order is submitted. Reload these three
allowlisted values without interrupting the broker socket:

```bash
pm2 sendSignal SIGUSR2 samsonmutuafx-backend
```

Static secrets and IBKR connection parameters are intentionally not hot
reloaded. Change those in `.env.production` and perform a controlled PM2 restart.
Configure bounded compressed PM2 logs once on the host with:

```bash
sh deployment/configure-pm2-logrotate.sh
```

## Maintenance And Archives

`bun run db:maintain` runs `VACUUM ANALYZE` without deleting rows. PM2 schedules
it for Saturday at 05:05 New York time.

`bun run db:archive` exports `broker_executions` rows older than 90 days to a
GZIP CSV under `ARCHIVE_DIRECTORY`. PM2 schedules this for Sunday at 02:00 New
York time. It does not delete the exported database rows.

`bun run archive:upload` uploads retained `.csv.gz` files to
`gs://$GCS_ARCHIVE_BUCKET/database_archives/` and verifies that each object
exists. PM2 schedules it for Sunday at 04:00 New York time. It skips cleanly
when the bucket is unset and never removes local files. Google Cloud
authentication uses Application Default Credentials; credentials are not kept
in source control.