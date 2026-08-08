import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import dashboard from '../services/dashboard.js';

export type RuntimeMetricKey =
  | 'LAST_IBKR_ACCOUNT_ID'
  | 'LAST_KNOWN_NEXT_VALID_ORDER_ID'
  | 'LAST_SESSION_SYNC_TIMESTAMP';

const RUNTIME_KEYS: readonly RuntimeMetricKey[] = [
  'LAST_IBKR_ACCOUNT_ID',
  'LAST_KNOWN_NEXT_VALID_ORDER_ID',
  'LAST_SESSION_SYNC_TIMESTAMP',
];
const runtimeKeySet = new Set<string>(RUNTIME_KEYS);
let updateQueue: Promise<void> = Promise.resolve();

function runtimeStatePath(): string {
  return resolve(
    process.env.RUNTIME_STATE_PATH?.trim() || './runtime-state.env'
  );
}

function validateMetric(key: RuntimeMetricKey, value: string): void {
  if (!value || /[\r\n\0]/.test(value)) {
    throw new Error(`${key} contains an invalid runtime metric value`);
  }
  if (key === 'LAST_KNOWN_NEXT_VALID_ORDER_ID') {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(`${key} must be a non-negative safe integer`);
    }
  }
  if (key === 'LAST_SESSION_SYNC_TIMESTAMP' && !Number.isFinite(Date.parse(value))) {
    throw new Error(`${key} must be an ISO timestamp`);
  }
}

function parseRuntimeState(content: string): Partial<Record<RuntimeMetricKey, string>> {
  const result: Partial<Record<RuntimeMetricKey, string>> = {};
  for (const line of content.split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator < 1 || line.trimStart().startsWith('#')) continue;
    const key = line.slice(0, separator).trim().toUpperCase();
    if (!runtimeKeySet.has(key)) continue;
    const value = line.slice(separator + 1).trim();
    validateMetric(key as RuntimeMetricKey, value);
    result[key as RuntimeMetricKey] = value;
  }
  return result;
}

async function readRuntimeState(): Promise<Partial<Record<RuntimeMetricKey, string>>> {
  try {
    return parseRuntimeState(await readFile(runtimeStatePath(), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

async function writeRuntimeState(
  state: Partial<Record<RuntimeMetricKey, string>>
): Promise<void> {
  const path = runtimeStatePath();
  const temporaryPath = `${path}.${process.pid}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  const content = RUNTIME_KEYS
    .filter((key) => state[key])
    .map((key) => `${key}=${state[key]}`)
    .join('\n');
  await writeFile(temporaryPath, `${content}\n`, { mode: 0o600 });
  await chmod(temporaryPath, 0o600);
  await rename(temporaryPath, path);
}

export class RuntimeStateManager {
  static async update(
    metrics: Partial<Record<RuntimeMetricKey, string | number>>
  ): Promise<void> {
    const operation = updateQueue.then(async () => {
      const state = await readRuntimeState();
      for (const [rawKey, rawValue] of Object.entries(metrics)) {
        if (!runtimeKeySet.has(rawKey)) {
          throw new Error(`Runtime metric is not allowlisted: ${rawKey}`);
        }
        const key = rawKey as RuntimeMetricKey;
        const value = String(rawValue).trim();
        validateMetric(key, value);
        state[key] = value;
      }
      await writeRuntimeState(state);
      Object.assign(process.env, state);
      dashboard.logExecution(
        `[Runtime State] Persisted ${Object.keys(metrics).join(', ')}`,
        'INFO'
      );
    });
    updateQueue = operation.catch(() => {});
    return operation;
  }

  static async reload(): Promise<number> {
    const state = await readRuntimeState();
    let reloadCount = 0;
    for (const [key, value] of Object.entries(state)) {
      if (process.env[key] !== value) {
        process.env[key] = value;
        reloadCount += 1;
      }
    }
    return reloadCount;
  }
}

export function initializeRuntimeStateReload(): void {
  process.on('SIGUSR2', () => {
    void RuntimeStateManager.reload()
      .then((reloadCount) => {
        dashboard.logExecution(
          `[Lifecycle] Reloaded ${reloadCount} allowlisted runtime metrics; broker connection preserved.`,
          'SUCCESS'
        );
      })
      .catch((error) => {
        dashboard.logExecution(
          `[Lifecycle] Runtime-state reload failed: ${error instanceof Error ? error.message : String(error)}`,
          'ERROR'
        );
      });
  });
}