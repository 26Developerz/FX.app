import { eq } from 'drizzle-orm';
import type { App } from '../index.js';
import * as schema from '../db/schema/schema.js';
import { decryptApiKey } from './encryption.js';

export type OandaEnvironment = 'practice' | 'live';

export interface OandaCredentials {
  accountId: string;
  apiKey: string;
  environment: OandaEnvironment;
  isActive: boolean;
  source: 'environment' | 'database';
}

function getEnvironmentCredentials(): OandaCredentials | null {
  const apiKey = process.env.OANDA_ACCESS_TOKEN?.trim();
  const accountId = process.env.OANDA_ACCOUNT_ID?.trim();

  if (!apiKey && !accountId) return null;
  if (!apiKey || !accountId) {
    throw new Error(
      'OANDA_ACCESS_TOKEN and OANDA_ACCOUNT_ID must both be configured'
    );
  }

  const environment = process.env.OANDA_ENVIRONMENT?.trim().toLowerCase() || 'practice';
  if (environment !== 'practice' && environment !== 'live') {
    throw new Error('OANDA_ENVIRONMENT must be practice or live');
  }

  return {
    accountId,
    apiKey,
    environment,
    isActive: true,
    source: 'environment',
  };
}

export async function resolveOandaCredentials(
  userId: string,
  db: App['db']
): Promise<OandaCredentials | null> {
  const environmentCredentials = getEnvironmentCredentials();
  if (environmentCredentials) return environmentCredentials;

  const credentials = await db.query.oandaCredentials.findFirst({
    where: eq(schema.oandaCredentials.userId, userId),
  });

  if (!credentials) return null;

  return {
    accountId: credentials.accountId,
    apiKey: decryptApiKey(credentials.apiKey),
    environment: credentials.environment,
    isActive: credentials.isActive,
    source: 'database',
  };
}