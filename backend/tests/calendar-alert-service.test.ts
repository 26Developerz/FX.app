import { afterEach, describe, expect, test } from 'bun:test';
import {
  dispatchImminentCalendarAlerts,
  resetCalendarAlertsForTesting,
} from '../src/services/calendar-alert-service';
import { setMacroEventsForTesting } from '../src/services/calendar-context-service';

afterEach(() => {
  delete process.env.DISCORD_WEBHOOK_URL;
  delete process.env.SLACK_WEBHOOK_URL;
  resetCalendarAlertsForTesting();
  setMacroEventsForTesting([]);
});

describe('calendar webhook alerts', () => {
  test('delivers imminent events once to configured webhooks', async () => {
    const originalFetch = globalThis.fetch;
    const now = Date.parse('2026-07-29T12:00:00Z');
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.test/webhook';
    process.env.SLACK_WEBHOOK_URL = 'https://slack.test/webhook';
    setMacroEventsForTesting([
      {
        id: 'event-1',
        country: 'USD',
        event: 'Federal Reserve Decision',
        impact: 'HIGH',
        timestamp: now + 60_000,
        prior: '4.50%',
        forecast: '4.25%',
      },
    ]);
    const requests: Request[] = [];
    globalThis.fetch = (async (input, init) => {
      requests.push(new Request(input, init));
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    try {
      expect(await dispatchImminentCalendarAlerts(now)).toBe(1);
      expect(await dispatchImminentCalendarAlerts(now)).toBe(0);
      expect(requests).toHaveLength(2);
      expect(requests.map((request) => request.url)).toEqual([
        'https://discord.test/webhook',
        'https://slack.test/webhook',
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('ignores events outside the alert window', async () => {
    const now = Date.parse('2026-07-29T12:00:00Z');
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.test/webhook';
    setMacroEventsForTesting([
      {
        id: 'event-2',
        country: 'GBP',
        event: 'GDP',
        impact: 'HIGH',
        timestamp: now + 3 * 60_000,
      },
    ]);
    expect(await dispatchImminentCalendarAlerts(now)).toBe(0);
  });
});