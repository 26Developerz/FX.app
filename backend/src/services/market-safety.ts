import type { StrategyCandle } from './precision-entry-strategy.js';

const NEWS_WINDOW_MS = 30 * 60 * 1000;
const NEWS_REQUEST_TIMEOUT_MS = 5000;

interface EconomicCalendarEvent {
  impact?: unknown;
  time?: unknown;
  timestamp?: unknown;
  date?: unknown;
}

function eventTimestamp(event: EconomicCalendarEvent): number | null {
  const value = event.time ?? event.timestamp ?? event.date;
  if (typeof value === 'number') {
    const milliseconds = value < 10_000_000_000 ? value * 1000 : value;
    return Number.isFinite(milliseconds) ? milliseconds : null;
  }
  if (typeof value !== 'string') return null;
  const numericValue = Number(value.trim());
  if (value.trim() && Number.isFinite(numericValue)) {
    return numericValue < 10_000_000_000 ? numericValue * 1000 : numericValue;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function hasImminentHighImpactNews(
  events: unknown,
  now = Date.now()
): boolean {
  if (!Array.isArray(events)) return false;
  return events.some((event) => {
    if (!event || typeof event !== 'object') return false;
    const calendarEvent = event as EconomicCalendarEvent;
    if (String(calendarEvent.impact || '').toUpperCase() !== 'HIGH') return false;
    const timestamp = eventTimestamp(calendarEvent);
    if (timestamp === null) return false;
    const delay = timestamp - now;
    return delay >= 0 && delay <= NEWS_WINDOW_MS;
  });
}

export async function isHighImpactNewsImminent(): Promise<boolean> {
  const calendarUrl = process.env.ECONOMIC_CALENDAR_URL?.trim();
  if (!calendarUrl) return false;

  try {
    const response = await fetch(calendarUrl, {
      headers: process.env.ECONOMIC_CALENDAR_TOKEN
        ? { Authorization: `Bearer ${process.env.ECONOMIC_CALENDAR_TOKEN}` }
        : undefined,
      signal: AbortSignal.timeout(NEWS_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const payload = (await response.json()) as unknown;
    const events =
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as { events?: unknown }).events
        : payload;
    return hasImminentHighImpactNews(events);
  } catch {
    return false;
  }
}

export function calculateAverageTrueRange(
  candles: StrategyCandle[],
  period = 14
): number | null {
  if (candles.length < 2 || !Number.isInteger(period) || period <= 0) return null;
  const ranges: number[] = [];
  const start = Math.max(1, candles.length - period);
  for (let index = start; index < candles.length; index++) {
    const candle = candles[index];
    const previous = candles[index - 1];
    if (
      !candle ||
      !previous ||
      ![candle.high, candle.low, previous.close].every(Number.isFinite)
    ) {
      return null;
    }
    ranges.push(
      Math.max(
        candle.high - candle.low,
        Math.abs(candle.high - previous.close),
        Math.abs(candle.low - previous.close)
      )
    );
  }
  if (ranges.length === 0) return null;
  return ranges.reduce((total, range) => total + range, 0) / ranges.length;
}

export function isFlashSpike(
  currentPrice: number,
  previousPrice: number,
  volatilityAtr: number,
  multiplier = 2.5
): boolean {
  if (
    ![currentPrice, previousPrice, volatilityAtr, multiplier].every(Number.isFinite) ||
    volatilityAtr <= 0 ||
    multiplier <= 0
  ) {
    return false;
  }
  return Math.abs(currentPrice - previousPrice) > volatilityAtr * multiplier;
}

export function calculateSlippagePips(
  targetPrice: number,
  actualFillPrice: number,
  pipLocation: number
): number {
  if (
    !Number.isFinite(targetPrice) ||
    !Number.isFinite(actualFillPrice) ||
    !Number.isInteger(pipLocation)
  ) {
    throw new Error('Valid prices and pip location are required');
  }
  const pips = Math.abs(targetPrice - actualFillPrice) / 10 ** pipLocation;
  return Math.round(pips * 100_000_000) / 100_000_000;
}