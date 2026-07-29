## Getting Started

**1. Create a GitHub Personal Access Token:**
- Go to [GitHub Settings → Developer settings → Personal access tokens → Tokens (classic)](https://github.com/settings/tokens)
- Generate a token with `read:packages` scope

**2. Set the token and install:**
```bash
export NPM_TOKEN=<your-token>
npm install
npm run dev
```

**Important:** Never commit your token. Use environment variables locally or secure secrets in CI/CD.

## Environment secrets

Copy `.env.example` to `.env` and configure the backend secrets:

```dotenv
FERNET_KEY=<base64-encoded-32-byte-key>
OANDA_ACCESS_TOKEN=<oanda-access-token>
OANDA_ACCOUNT_ID=<oanda-account-id>
OANDA_ENVIRONMENT=practice
TRADING_ROUND_TRIP_FEE_RATE=0
REDIS_REST_URL=<redis-http-endpoint>
REDIS_REST_TOKEN=<redis-http-token-if-required>
CHROMA_URL=<chroma-server-url>
CHROMA_TOKEN=<chroma-token-if-required>
TRADING_MEMORY_MIN_WIN_RATE=0.55
TRADING_MEMORY_FAIL_OPEN=false
TRADING_MEMORY_DYNAMIC_SIZING=false
ECONOMIC_CALENDAR_URL=<economic-calendar-json-endpoint>
ECONOMIC_CALENDAR_TOKEN=<calendar-token-if-required>
TRADING_FLASH_SPIKE_ATR_MULTIPLIER=2.5
TRADING_EMERGENCY_FREEZE_SECONDS=1800
```

Use `OANDA_ENVIRONMENT=practice` for demo accounts and `live` for production.
The backend selects OANDA's official `api-fxpractice.oanda.com` or
`api-fxtrade.oanda.com` v3 endpoint; `https://oanda.com/v3` is not an API base
URL. The existing `OANDA_ACCESS_TOKEN` name is retained for compatibility with
encrypted credentials configured through the app.

Redis and Chroma are optional. When configured, Redis stores market structure,
five-minute signal locks, and open-trade context. Chroma compares each precision
entry with the ten nearest completed setups matching its instrument, direction,
strategy, session, and macro trend, then blocks entries below the
configured historical win rate. With no prior outcomes, the setup is allowed so
the engine can learn. Closed trades are labeled from actual OANDA realized P&L;
signed pip performance, direction, macro trend, volatility, strategy, session,
and market context are archived; no simulated result is written. Memory service
errors block new entries unless `TRADING_MEMORY_FAIL_OPEN=true` is explicitly
set. The backend generates deterministic local embeddings for Chroma's v2 REST
API; the server does not load or execute remote embedding models.

The engine always preserves broker-valid sizing and protection. Set
`TRADING_MEMORY_DYNAMIC_SIZING=true` to opt into bounded confidence sizing: the
normal $100 home-value target becomes $50 below 60% historical accuracy, remains
$100 from 60% through 74.9%, and becomes $150 at 75% or above. Set it to `false`
to retain the fixed-$100 contract while still using the 55% memory gate.

When `ECONOMIC_CALENDAR_URL` is configured, new entries are paused for
high-impact events scheduled in the next 30 minutes. The endpoint may return an
event array or `{ "events": [...] }`; timestamps may be ISO strings, Unix
seconds, or Unix milliseconds. An unavailable calendar does not halt trading,
matching the configured best-effort news policy.

The M1 scanner also compares the latest close-to-close move with 14-period ATR.
A move above `TRADING_FLASH_SPIKE_ATR_MULTIPLIER` creates a Redis emergency
freeze for the configured TTL and publishes a `mobile:notifications` warning.
Chroma outcome metadata includes trigger price, actual OANDA fill price, and
absolute slippage calculated from OANDA's instrument-specific pip location.

`REDIS_REST_URL` must expose Redis commands over an Upstash-compatible HTTP API.
When it is absent outside production, `TRADING_MEMORY_LOCAL_FALLBACK=true`
provides a process-local simulation with signal-lock and expiry behavior. The
fallback is never enabled in production, where durable Redis remains required.
Run Chroma as a service and point `CHROMA_URL` at it. To retain Chroma data on a
mounted volume, configure that volume on the Chroma server itself; the backend
does not assume a Mac filesystem path is directly mounted on the VM.

Each Forex and cryptocurrency order targets $100 in the OANDA account's home
currency. The engine converts instrument quote value into the account's home
currency, rounds units down to the broker precision, and skips entries when an
OANDA minimum or maximum would violate that fixed order value. `TRADING_ROUND_TRIP_FEE_RATE`
is the total entry-and-exit commission as a decimal fraction of entry price (for
example, `0.001` is 0.1%). Broker spread is already included because breakeven
and trailing activation use the executable closing quote.

Generate `FERNET_KEY` with:

```bash
openssl rand -base64 32
```

The backend loads `.env` at startup. OANDA environment credentials take
precedence over encrypted per-user database credentials. The `.env` file is
ignored by Git; `.env.example` contains placeholders only.

## PM2 deployment

The production process definition contains two single-instance services:

- `oanda-chroma` runs ChromaDB on `127.0.0.1:8000` with persistent data under
	`/opt/algoedgefx/chroma/data`.
- `oanda-backend` runs the unified API, scanner, protected order executor,
	reconciliation loop, and memory gate.

On an existing VM where systemd already owns the backend, start only Chroma to
avoid duplicate trading engines:

```bash
./process-manager/node_modules/.bin/pm2 start ecosystem.config.cjs --only oanda-chroma
```

After explicitly disabling the old backend service, PM2 can own both processes:

```bash
cd backend
npm install
npm run build
cd ..
npx pm2 start ecosystem.config.cjs
npx pm2 save
```

After changing environment variables or the process definition:

```bash
npx pm2 restart ecosystem.config.cjs --update-env
```

The scanner and executor intentionally run in one backend process. Starting
additional standalone order listeners would bypass the app's per-user engine,
fixed-value sizing, duplicate-position checks, broker-valid stop prices, and
database reconciliation.

## Database

This template uses Neon (Postgres) for the database.

**After editing `src/db/schema.ts`, push your changes:**
```bash
npm run db:push
```

This command generates migration files and applies them to the database.

**Or run steps separately:**
```bash
# Generate migration files
npm run db:generate

# Apply migrations
npm run db:migrate
```

## Customization

- Add your API endpoints in `src/index.ts`
- Define your database schema in `src/db/schema.ts`
- Generate and apply migrations as needed
