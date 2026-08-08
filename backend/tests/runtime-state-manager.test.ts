import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeStateManager } from '../src/config/runtime-state-manager';
import dashboard from '../src/services/dashboard';

const temporaryDirectories: string[] = [];
const originalRuntimeStatePath = process.env.RUNTIME_STATE_PATH;
const originalLogLevel = process.env.LOG_LEVEL;
const originalFernetKey = process.env.FERNET_KEY;

function restoreEnvironment(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

afterEach(async () => {
  restoreEnvironment('RUNTIME_STATE_PATH', originalRuntimeStatePath);
  restoreEnvironment('LOG_LEVEL', originalLogLevel);
  restoreEnvironment('FERNET_KEY', originalFernetKey);
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true })
  ));
});

async function useTemporaryStatePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'fx-runtime-state-'));
  temporaryDirectories.push(directory);
  const path = join(directory, 'runtime-state.env');
  process.env.RUNTIME_STATE_PATH = path;
  return path;
}

describe('RuntimeStateManager', () => {
  test('atomically persists only allowlisted runtime metrics with private permissions', async () => {
    const path = await useTemporaryStatePath();
    await RuntimeStateManager.update({
      LAST_IBKR_ACCOUNT_ID: 'DU123456',
      LAST_KNOWN_NEXT_VALID_ORDER_ID: 7401,
      LAST_SESSION_SYNC_TIMESTAMP: '2026-07-31T12:00:00.000Z',
    });

    expect(await readFile(path, 'utf8')).toBe(
      'LAST_IBKR_ACCOUNT_ID=DU123456\n' +
      'LAST_KNOWN_NEXT_VALID_ORDER_ID=7401\n' +
      'LAST_SESSION_SYNC_TIMESTAMP=2026-07-31T12:00:00.000Z\n'
    );
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test('reloads allowlisted values and ignores static secrets', async () => {
    const path = await useTemporaryStatePath();
    process.env.FERNET_KEY = 'unchanged-secret';
    await writeFile(path,
      'LAST_IBKR_ACCOUNT_ID=DU999999\nFERNET_KEY=attacker-value\n',
      { mode: 0o600 }
    );

    expect(await RuntimeStateManager.reload()).toBe(1);
    expect(process.env.LAST_IBKR_ACCOUNT_ID).toBe('DU999999');
    expect(process.env.FERNET_KEY).toBe('unchanged-secret');
  });

  test('suppresses informational dashboard logs at WARN level', () => {
    process.env.LOG_LEVEL = 'WARN';
    const info = spyOn(console, 'info').mockImplementation(() => {});
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      dashboard.logExecution('hidden metric', 'INFO');
      dashboard.logExecution('visible warning', 'WARN');
      expect(info).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });
});