export interface CalendarEvent {
  id: string;
  country: string;
  event: string;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  timestamp: number;
  prior?: string;
  forecast?: string;
}

const MACRO_WINDOW_MS = 30 * 60 * 1000;
const CALENDAR_TIMEOUT_MS = 5000;
const DEFAULT_CALENDAR_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FAST_CALENDAR_SYNC_INTERVAL_MS = 15 * 60 * 1000;
let activeMacroEvents: CalendarEvent[] = [];
let lastCalendarSyncAt = 0;

const COUNTRY_CURRENCY_CODES: Record<string, string> = {
  US: 'USD',
  USA: 'USD',
  GB: 'GBP',
  GBR: 'GBP',
  UK: 'GBP',
  EU: 'EUR',
  JP: 'JPY',
  JPN: 'JPY',
  CA: 'CAD',
  CAN: 'CAD',
  AU: 'AUD',
  AUS: 'AUD',
  NZ: 'NZD',
  NZL: 'NZD',
  CH: 'CHF',
  CHE: 'CHF',
};

function normalizeTimestamp(value: unknown): number | null {
  if (typeof value === 'number') {
    const timestamp = value < 10_000_000_000 ? value * 1000 : value;
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  if (typeof value !== 'string') return null;
  const numeric = Number(value.trim());
  if (value.trim() && Number.isFinite(numeric)) {
    return numeric < 10_000_000_000 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeCalendarEvents(payload: unknown): CalendarEvent[] {
  const records =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as { events?: unknown; economic_calendar?: unknown }).events ??
        (payload as { economic_calendar?: unknown }).economic_calendar
      : payload;
  if (!Array.isArray(records)) return [];

  return records.flatMap((record) => {
    if (!record || typeof record !== 'object') return [];
    const value = record as Record<string, unknown>;
    const rawImpact = String(
      value.impact ?? value.volatility ?? value.importance ?? ''
    ).toUpperCase();
    const impact = rawImpact === '3' ? 'HIGH' : rawImpact;
    const timestamp = normalizeTimestamp(
      value.timestamp ?? value.time ?? value.date ?? value.dateUtc
    );
    const rawCountry = String(value.country ?? value.currency ?? '')
      .trim()
      .toUpperCase();
    const country = COUNTRY_CURRENCY_CODES[rawCountry] || rawCountry;
    const event = String(
      value.event ?? value.event_name ?? value.title ?? value.name ?? ''
    ).trim();
    const id = String(value.id ?? `${country}_${event}_${timestamp}`).trim();
    const prior = String(value.prior ?? '').trim();
    const forecast = String(value.forecast ?? '').trim();
    return impact === 'HIGH' && timestamp !== null && country && event
      ? [{
          id,
          country,
          event,
          impact: 'HIGH' as const,
          timestamp,
          ...(prior ? { prior } : {}),
          ...(forecast ? { forecast } : {}),
        }]
      : [];
  });
}

export function getCalendarSyncIntervalMs(): number {
  return (
    process.env.CALENDAR_API_URL ||
    process.env.ECONOMIC_CALENDAR_URL
  )?.trim()
    ? FAST_CALENDAR_SYNC_INTERVAL_MS
    : DEFAULT_CALENDAR_SYNC_INTERVAL_MS;
}

function getConfiguredCalendarUrl(): string {
  return (
    process.env.CALENDAR_API_URL?.trim() ||
    process.env.ECONOMIC_CALENDAR_URL?.trim() ||
    ''
  );
}

export async function refreshEconomicCalendar(): Promise<void> {
  const calendarUrl = getConfiguredCalendarUrl();
  if (!calendarUrl) {
    activeMacroEvents = [];
    lastCalendarSyncAt = 0;
    return;
  }
  const now = Date.now();
  if (now - lastCalendarSyncAt < getCalendarSyncIntervalMs()) return;
  lastCalendarSyncAt = now;

  try {
    const bearerToken =
      process.env.CALENDAR_API_TOKEN ||
      process.env.ECONOMIC_CALENDAR_TOKEN;
    const requestUrl = new URL(calendarUrl);
    requestUrl.searchParams.set(
      'rangeStart',
      new Date(now - 24 * 60 * 60 * 1000).toISOString()
    );
    requestUrl.searchParams.set(
      'rangeEnd',
      new Date(now + 48 * 60 * 60 * 1000).toISOString()
    );
    const response = await fetch(requestUrl, {
      headers: bearerToken
        ? { Authorization: `Bearer ${bearerToken}`, Accept: 'application/json' }
        : { Accept: 'application/json' },
      signal: AbortSignal.timeout(CALENDAR_TIMEOUT_MS),
    });
    if (!response.ok) return;
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('json')) return;
    const events = normalizeCalendarEvents(await response.json());
    activeMacroEvents = events;
  } catch {
    // Preserve the last successful calendar snapshot and fail open.
  }
}

export function setMacroEventsForTesting(events: CalendarEvent[]): void {
  activeMacroEvents = [...events];
  lastCalendarSyncAt = 0;
}

export function getImminentMacroEvents(
  now = Date.now(),
  beforeMs = 60_000,
  afterMs = 2 * 60_000
): CalendarEvent[] {
  return activeMacroEvents.filter((event) => {
    const delay = event.timestamp - now;
    return delay >= -beforeMs && delay <= afterMs;
  });
}

export function getMacroNewsContext(
  instrument: string,
  now = Date.now()
): string {
  const targetCurrencies = instrument.toUpperCase().split('_');
  const matchingEvent = activeMacroEvents.find(
    (event) =>
      targetCurrencies.includes(event.country) &&
      Math.abs(event.timestamp - now) <= MACRO_WINDOW_MS
  );
  if (!matchingEvent) return 'STANDARD_REGIME_MARKET_CONSOLIDATION';
  const eventToken = matchingEvent.event
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `HIGH_VOLATILITY_ANNOUNCEMENT_${matchingEvent.country}_${eventToken}`;
}