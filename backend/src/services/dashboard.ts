export type DashboardLogLevel = 'INFO' | 'WARN' | 'ERROR' | 'SUCCESS' | 'ALERT';

const priorities: Record<DashboardLogLevel, number> = {
  INFO: 20,
  SUCCESS: 20,
  WARN: 30,
  ALERT: 30,
  ERROR: 40,
};

function configuredPriority(): number {
  const configured = process.env.LOG_LEVEL?.trim().toUpperCase() || 'INFO';
  if (configured === 'ERROR') return 40;
  if (configured === 'WARN') return 30;
  return 20;
}

const dashboard = {
  logExecution(message: string, level: DashboardLogLevel): void {
    if (priorities[level] < configuredPriority()) return;
    const output = `[${new Date().toISOString()}] [${level}] ${message}`;
    if (level === 'ERROR') {
      console.error(output);
      return;
    }
    if (level === 'WARN' || level === 'ALERT') {
      console.warn(output);
      return;
    }
    console.info(output);
  },
};

export default dashboard;