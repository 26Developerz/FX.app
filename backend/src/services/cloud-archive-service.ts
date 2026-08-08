import cron, { type ScheduledTask } from 'node-cron';
import { archiveOldExecutions } from '../scripts/archive-executions.js';
import { uploadArchives } from '../scripts/upload-archives.js';
import dashboard from './dashboard.js';

const DEFAULT_SCHEDULE = '0 4 * * *';
const DEFAULT_TIMEZONE = 'America/New_York';

let archiveTask: ScheduledTask | null = null;
let activeSweep: Promise<void> | null = null;

export function executeCloudBackupSweep(): Promise<void> {
  if (activeSweep) {
    dashboard.logExecution('[Cloud Archive] A backup sweep is already running; skipping', 'WARN');
    return activeSweep;
  }

  const bucketName = process.env.GCS_ARCHIVE_BUCKET?.trim();
  if (!bucketName) {
    return Promise.reject(new Error('GCS_ARCHIVE_BUCKET is required for cloud archive sweeps'));
  }
  activeSweep = (async () => {
    dashboard.logExecution('[Cloud Archive] Exporting retained history and sweeping archives', 'INFO');
    try {
      const retentionDays = Number.parseInt(process.env.ARCHIVE_RETENTION_DAYS || '90', 10);
      if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) {
        throw new Error('ARCHIVE_RETENTION_DAYS must be a positive integer');
      }
      await archiveOldExecutions({ retentionDays });
      const result = await uploadArchives({ bucketName });
      dashboard.logExecution(
        `[Cloud Archive] Sweep complete; uploaded ${result.uploaded.length} archive(s)`,
        'SUCCESS'
      );
    } catch (error) {
      dashboard.logExecution(
        `[Cloud Archive] Sweep failed: ${error instanceof Error ? error.message : String(error)}`,
        'ERROR'
      );
      throw error;
    } finally {
      activeSweep = null;
    }
  })();
  return activeSweep;
}

export function startCloudArchiveSchedule(): void {
  if (archiveTask) return;
  if (!process.env.GCS_ARCHIVE_BUCKET?.trim()) {
    dashboard.logExecution(
      '[Cloud Archive] Schedule disabled because GCS_ARCHIVE_BUCKET is not configured',
      'WARN'
    );
    return;
  }
  const schedule = process.env.GCS_ARCHIVE_CRON?.trim() || DEFAULT_SCHEDULE;
  const timezone = process.env.GCS_ARCHIVE_TIMEZONE?.trim() || DEFAULT_TIMEZONE;
  if (!cron.validate(schedule)) {
    throw new Error(`Invalid GCS archive cron expression: ${schedule}`);
  }

  archiveTask = cron.schedule(
    schedule,
    () => {
      void executeCloudBackupSweep().catch(() => {});
    },
    { timezone, noOverlap: true }
  );
  dashboard.logExecution(
    `[Cloud Archive] Schedule armed (${schedule}, ${timezone})`,
    'INFO'
  );
}

export async function stopCloudArchiveSchedule(): Promise<void> {
  archiveTask?.destroy();
  archiveTask = null;
  await activeSweep?.catch(() => {});
}