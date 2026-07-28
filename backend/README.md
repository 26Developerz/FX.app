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
```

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
