import {
  getCalendarSyncIntervalMs,
  getMacroNewsContext,
  refreshEconomicCalendar,
} from './calendar-context-service.js';
import { dispatchImminentCalendarAlerts } from './calendar-alert-service.js';

let syncTimer: NodeJS.Timeout | null = null;
let alertTimer: NodeJS.Timeout | null = null;

function reportBackgroundError(task: string, error: unknown): void {
  console.error(
    `[Economic Calendar] ${task} failed:`,
    error instanceof Error ? error.message : String(error)
  );
}

export async function syncEconomicCalendar(): Promise<void> {
  await refreshEconomicCalendar();
  await dispatchImminentCalendarAlerts();
}

export async function startEconomicCalendarSync(): Promise<void> {
  const configured = Boolean(
    process.env.CALENDAR_API_URL?.trim() ||
      process.env.ECONOMIC_CALENDAR_URL?.trim()
  );
  if (syncTimer) return;
  if (configured) {
    void syncEconomicCalendar().catch((error) => reportBackgroundError('initial sync', error));
  }
  syncTimer = setInterval(() => {
    void syncEconomicCalendar().catch((error) => reportBackgroundError('scheduled sync', error));
  }, getCalendarSyncIntervalMs());
  syncTimer.unref();
  alertTimer = setInterval(() => {
    void dispatchImminentCalendarAlerts()
      .catch((error) => reportBackgroundError('alert dispatch', error));
  }, 60_000);
  alertTimer.unref();
}

export function stopEconomicCalendarSync(): void {
  if (syncTimer) clearInterval(syncTimer);
  if (alertTimer) clearInterval(alertTimer);
  syncTimer = null;
  alertTimer = null;
}

export function getEconomicCalendarMarketRegime(instrument: string): string {
  return getMacroNewsContext(instrument);
}