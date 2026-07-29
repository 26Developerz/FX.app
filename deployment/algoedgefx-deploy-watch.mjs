import { access, rename, rm } from 'node:fs/promises';
import { watch } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

const appRoot = process.env.ALGOEDGEFX_ROOT || '/opt/algoedgefx';
const debounceMs = Number(process.env.DEPLOY_DEBOUNCE_MS || 2000);

const targets = {
  backend: {
    root: path.join(appRoot, 'backend'),
    ignored: ['dist', 'dist.next', 'dist.previous', 'node_modules', 'pglite-data', 'pglite-backups', '.deploy-backups'],
    relevant: (filename) => filename.startsWith('src/') || [
      'package.json',
      'package-lock.json',
      'tsconfig.json',
    ].includes(filename),
  },
  frontend: {
    root: path.join(appRoot, 'frontend'),
    ignored: ['dist', 'dist.next', 'dist.previous', 'node_modules', '.expo', '.git', '.vscode', 'deployment'],
    relevant: () => true,
  },
};

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      ...options,
      env: { ...process.env, ...options.env },
    });

    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`${command} exited with ${code ?? signal}`));
    });
  });
}

async function swapBuild(root) {
  const current = path.join(root, 'dist');
  const next = path.join(root, 'dist.next');
  const previous = path.join(root, 'dist.previous');

  await rm(previous, { recursive: true, force: true });
  const currentExists = await access(current).then(() => true, () => false);
  if (!currentExists) {
    await rename(next, current);
    return;
  }
  await rename(current, previous);

  try {
    await rename(next, current);
  } catch (error) {
    await rename(previous, current);
    throw error;
  }
}

async function deployBackend() {
  const { root } = targets.backend;
  await rm(path.join(root, 'dist.next'), { recursive: true, force: true });
  await run(path.join(root, 'node_modules/.bin/esbuild'), [
    'src/index.ts',
    '--bundle',
    '--outdir=dist.next',
    '--platform=node',
    '--target=node20',
    '--format=esm',
    '--packages=external',
    '--sourcemap',
  ], { cwd: root });
  await swapBuild(root);
  await run('/usr/bin/sudo', ['-n', '/bin/systemctl', 'restart', 'algoedgefx.service']);
}

async function deployFrontend() {
  const { root } = targets.frontend;
  await rm(path.join(root, 'dist.next'), { recursive: true, force: true });
  await run(path.join(root, 'node_modules/.bin/expo'), [
    'export',
    '-p',
    'web',
    '--output-dir',
    'dist.next',
  ], { cwd: root, env: { EXPO_NO_TELEMETRY: '1' } });
  await run(path.join(root, 'node_modules/.bin/workbox'), [
    'generateSW',
    'workbox-config.js',
  ], { cwd: root, env: { WEB_DIST_DIR: 'dist.next' } });
  await swapBuild(root);
}

function createQueue(name, deploy) {
  let timer;
  let running = false;
  let pending = false;

  async function execute() {
    if (running) {
      pending = true;
      return;
    }

    running = true;
    log(`${name} deployment started`);
    try {
      await deploy();
      log(`${name} deployment completed`);
    } catch (error) {
      console.error(`${new Date().toISOString()} ${name} deployment failed:`, error);
    } finally {
      running = false;
      if (pending) {
        pending = false;
        schedule();
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(execute, debounceMs);
  }

  return schedule;
}

function shouldIgnore(filename, ignored) {
  return filename.split(path.sep).some((part) => ignored.includes(part));
}

async function startWatcher(name, target, deploy) {
  await access(target.root);
  const schedule = createQueue(name, deploy);
  const watcher = watch(target.root, { recursive: true }, (_eventType, rawFilename) => {
    const filename = rawFilename?.toString();
    if (!filename || shouldIgnore(filename, target.ignored) || !target.relevant(filename)) {
      return;
    }

    log(`${name} change detected: ${filename}`);
    schedule();
  });
  watcher.on('error', (error) => {
    console.error(`${new Date().toISOString()} ${name} watcher error:`, error);
  });
  log(`watching ${target.root}`);
}

const deployOnce = process.argv.find((argument) => argument.startsWith('--deploy='))?.split('=')[1];

if (deployOnce) {
  const deployments = { backend: deployBackend, frontend: deployFrontend };
  const deploy = deployments[deployOnce];
  if (!deploy) {
    throw new Error(`Unknown deployment target: ${deployOnce}`);
  }

  log(`${deployOnce} one-shot deployment started`);
  await deploy();
  log(`${deployOnce} one-shot deployment completed`);
} else {
  await Promise.all([
    startWatcher('backend', targets.backend, deployBackend),
    startWatcher('frontend', targets.frontend, deployFrontend),
  ]);
}