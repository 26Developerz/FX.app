import type { App } from '../index.js';
import { resolveOandaCredentials } from '../config/oanda-credentials.js';

interface InstrumentData {
  name: string;
  type: string;
  displayName?: string;
  tags?: Array<{ type?: string; name?: string }>;
}

type AssetClass = 'forex' | 'cryptocurrency' | 'unsupported';

interface PriceQuote {
  instrument: string;
  bids?: Array<{ price: string }>;
  asks?: Array<{ price: string }>;
}

interface TopPair {
  instrument: string;
  display_name: string;
  asset_class: AssetClass;
  activity_score: number;
  spread_pips: number;
  combined_score: number;
  rank: number;
}

interface ScanResult {
  top_pairs: TopPair[];
  scanned_count: number;
  selected_at: string;
}

export function classifyInstrumentAsset(
  instrument: Pick<InstrumentData, 'type' | 'tags'>
): AssetClass {
  const brokerClassification = [
    instrument.type,
    ...(instrument.tags || []).flatMap((tag) => [tag.type, tag.name]),
  ]
    .filter((value): value is string => Boolean(value))
    .join(' ');

  return /crypto|digital[ _-]?asset/i.test(brokerClassification)
    ? 'cryptocurrency'
    : instrument.type === 'CURRENCY'
    ? 'forex'
    : 'unsupported';
}

export function selectSupportedAccountInstruments(
  availableInstruments: Array<{ name?: string }>
): string[] {
  return [
    ...new Set(
      availableInstruments
        .map((instrument) => instrument.name?.trim())
        .filter((name): name is string => Boolean(name))
    ),
  ];
}

const OANDA_PRACTICE_BASE = 'https://api-fxpractice.oanda.com';
const OANDA_LIVE_BASE = 'https://api-fxtrade.oanda.com';

async function callOandaApi(
  method: string,
  path: string,
  apiKey: string,
  baseUrl: string,
  body?: object
): Promise<Response> {
  const url = `${baseUrl}/v3${path}`;

  let attempts = 0;
  while (attempts < 2) {
    attempts++;
    try {
      const response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (response.status === 429) {
        if (attempts < 2) {
          await new Promise((r) => setTimeout(r, 5000));
          continue;
        }
      }

      return response;
    } catch (error) {
      if (attempts < 2) {
        await new Promise((r) => setTimeout(r, 5000));
      } else {
        throw error;
      }
    }
  }

  throw new Error('Failed to call OANDA API');
}

export async function scanInstruments(
  userId: string,
  db: App['db']
): Promise<ScanResult> {
  // 1. Fetch user's active OANDA credentials
  const cred = await resolveOandaCredentials(userId, db);

  if (!cred || !cred.isActive) {
    throw { code: 'NO_CREDENTIALS' };
  }

  // 2. Determine base URL
  const baseUrl =
    cred.environment === 'live' ? OANDA_LIVE_BASE : OANDA_PRACTICE_BASE;

  // 3. Fetch all instruments
  const instrumentsResponse = await callOandaApi(
    'GET',
    `/accounts/${cred.accountId}/instruments`,
    cred.apiKey,
    baseUrl
  );

  if (instrumentsResponse.status === 401) {
    throw { code: 'INVALID_KEY' };
  }

  if (!instrumentsResponse.ok) {
    throw {
      code: 'OANDA_ERROR',
      message: `Instruments fetch failed: ${instrumentsResponse.status}`,
    };
  }

  const instrumentsData = (await instrumentsResponse.json()) as {
    instruments?: InstrumentData[];
  };

  const availableInstruments = instrumentsData.instruments || [];
  const accountInstrumentNames = selectSupportedAccountInstruments(
    availableInstruments
  );
  const scanned_count = availableInstruments.length;

  if (accountInstrumentNames.length === 0) {
    throw {
      code: 'OANDA_ERROR',
      message: 'The connected account exposes no tradable instruments',
    };
  }

  const instrumentNames = accountInstrumentNames.join(',');
  const pricingResponse = await callOandaApi(
    'GET',
    `/accounts/${cred.accountId}/pricing?instruments=${instrumentNames}`,
    cred.apiKey,
    baseUrl
  );

  if (!pricingResponse.ok) {
    throw {
      code: 'OANDA_ERROR',
      message: `Pricing fetch failed: ${pricingResponse.status}`,
    };
  }

  const pricingData = (await pricingResponse.json()) as { prices?: PriceQuote[] };

  // Calculate spreads and spread scores
  const spreads: Record<string, number> = {};
  const spreadScores: Record<string, number> = {};

  for (const price of pricingData.prices || []) {
    if (!price.instrument) continue;

    const bid = parseFloat(price.bids?.[0]?.price || '0');
    const ask = parseFloat(price.asks?.[0]?.price || '0');
    const spread = ask - bid;

    spreads[price.instrument] = spread;
    spreadScores[price.instrument] = spread > 0 ? 1 / spread : 0;
  }

  // 7. Normalize spread scores
  const spreadScoreValues = Object.values(spreadScores);
  const minSpreadScore = Math.min(...spreadScoreValues);
  const maxSpreadScore = Math.max(...spreadScoreValues);
  const spreadScoreRange = maxSpreadScore - minSpreadScore;

  const normalizedSpreadScores: Record<string, number> = {};
  for (const [inst, score] of Object.entries(spreadScores)) {
    normalizedSpreadScores[inst] =
      spreadScoreRange > 0 ? (score - minSpreadScore) / spreadScoreRange : 0;
  }

  const selectedInstruments = accountInstrumentNames.map(
    (instrument) => [instrument, normalizedSpreadScores[instrument] || 0] as const
  );

  // 13. Build response
  const topPairs: TopPair[] = selectedInstruments.map(
    ([instrument, combined_score], idx) => {
    const spread = spreads[instrument] || 0;
    const isJpy = instrument.includes('JPY');
    const spread_pips = isJpy ? spread * 100 : spread * 10000;

    const instrData = availableInstruments.find((i) => i.name === instrument);
    const display_name = instrData?.displayName || instrument;

    return {
      instrument,
      display_name,
      asset_class: classifyInstrumentAsset(instrData || { type: '' }),
      activity_score: 0,
      spread_pips: parseFloat(spread_pips.toFixed(2)),
      combined_score: parseFloat((combined_score * 100).toFixed(2)),
      rank: idx + 1,
    };
    }
  );

  return {
    top_pairs: topPairs,
    scanned_count,
    selected_at: new Date().toISOString(),
  };
}
