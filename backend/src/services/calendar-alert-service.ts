import {
  getImminentMacroEvents,
  type CalendarEvent,
} from './calendar-context-service.js';

const deliveredEventIds = new Set<string>();

function eventDescription(event: CalendarEvent): string {
  return [
    `Country: ${event.country}`,
    `Time (UTC): ${new Date(event.timestamp).toISOString()}`,
    `Prior: ${event.prior || 'N/A'}`,
    `Forecast: ${event.forecast || 'N/A'}`,
  ].join('\n');
}

async function postWebhook(url: string, body: unknown): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function dispatchImminentCalendarAlerts(
  now = Date.now()
): Promise<number> {
  const discordUrl = process.env.DISCORD_WEBHOOK_URL?.trim();
  const slackUrl = process.env.SLACK_WEBHOOK_URL?.trim();
  if (!discordUrl && !slackUrl) return 0;

  let delivered = 0;
  for (const event of getImminentMacroEvents(now)) {
    if (deliveredEventIds.has(event.id)) continue;
    const title = `HIGH IMPACT NEWS: ${event.event} (${event.country})`;
    const description = eventDescription(event);
    const deliveries = await Promise.all([
      discordUrl
        ? postWebhook(discordUrl, {
            embeds: [{
              title,
              description,
              color: 15_158_332,
              timestamp: new Date().toISOString(),
            }],
          })
        : Promise.resolve(false),
      slackUrl
        ? postWebhook(slackUrl, {
            blocks: [
              {
                type: 'header',
                text: { type: 'plain_text', text: title },
              },
              {
                type: 'section',
                text: { type: 'mrkdwn', text: description },
              },
            ],
          })
        : Promise.resolve(false),
    ]);
    if (deliveries.some(Boolean)) {
      deliveredEventIds.add(event.id);
      delivered++;
    }
  }
  return delivered;
}

export function resetCalendarAlertsForTesting(): void {
  deliveredEventIds.clear();
}