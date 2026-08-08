export type IBKRAccountClass = 'NON_LIVE' | 'LIVE';

export interface IBKRConfig {
  expectedAccountClass: IBKRAccountClass;
  tradingEnabled: boolean;
  marketDataEnabled: boolean;
  host: string;
  port: number;
  clientId: number;
  expectedLiveAccountId: string | null;
  connectionTimeoutMs: number;
  deploymentHash: string;
}

function parseBoolean(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`${name} must be true or false`);
}

function parseInteger(value: string | undefined, fallback: number, name: string): number {
  const parsed = Number(value || fallback);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function parseClientId(value: string | undefined): number {
  const parsed = Number(value ?? 1);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error('IBKR_CLIENT_ID must be a non-negative integer');
  }
  return parsed;
}

export function getIBKRConfig(environment = process.env): IBKRConfig {
  const accountClass = (environment.IBKR_EXPECTED_ACCOUNT_CLASS || 'NON_LIVE')
    .trim().toUpperCase();
  if (accountClass !== 'NON_LIVE' && accountClass !== 'LIVE') {
    throw new Error('IBKR_EXPECTED_ACCOUNT_CLASS must be NON_LIVE or LIVE');
  }
  const tradingEnabled = parseBoolean(
    environment.IBKR_TRADING_ENABLED,
    false,
    'IBKR_TRADING_ENABLED'
  );
  if (tradingEnabled) {
    if (accountClass !== 'LIVE') {
      throw new Error('IBKR order transmission requires a LIVE account class');
    }
    if (!environment.IBKR_ACCOUNT?.trim()) {
      throw new Error('IBKR order transmission requires an explicit live account');
    }
    if (!parseBoolean(environment.LIVE_TRADING_ENABLED, false, 'LIVE_TRADING_ENABLED')) {
      throw new Error('IBKR order transmission requires LIVE_TRADING_ENABLED=true');
    }
    if (!environment.LIVE_DEPLOYMENT_HASH?.trim()) {
      throw new Error('IBKR order transmission requires LIVE_DEPLOYMENT_HASH');
    }
  }

  return {
    expectedAccountClass: accountClass,
    tradingEnabled,
    marketDataEnabled: parseBoolean(
      environment.IBKR_MARKET_DATA_ENABLED,
      false,
      'IBKR_MARKET_DATA_ENABLED'
    ),
    host: (environment.IBKR_HOST || '127.0.0.1').trim(),
    port: parseInteger(environment.IBKR_PORT, Number.NaN, 'IBKR_PORT'),
    clientId: parseClientId(environment.IBKR_CLIENT_ID),
    expectedLiveAccountId: environment.IBKR_ACCOUNT?.trim() || null,
    connectionTimeoutMs: parseInteger(
      environment.IBKR_CONNECTION_TIMEOUT_MS,
      10_000,
      'IBKR_CONNECTION_TIMEOUT_MS'
    ),
    deploymentHash: environment.LIVE_DEPLOYMENT_HASH?.trim() || 'UNRELEASED',
  };
}