import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';

export function loadScriptEnvironment(): void {
  const configuredPath = process.env.DOTENV_CONFIG_PATH?.trim();
  const result = config({
    path: configuredPath || fileURLToPath(new URL('../../.env', import.meta.url)),
    quiet: true,
  });
  if (result.error && configuredPath) throw result.error;
}