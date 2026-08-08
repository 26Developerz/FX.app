import { readFile, statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScriptEnvironment } from '../config/load-script-environment.js';

export interface VmPressureSnapshot {
  diskUsedRatio: number;
  memoryAvailableRatio: number;
}

export interface VmPressureThresholds {
  maxDiskUsedRatio: number;
  minMemoryAvailableRatio: number;
}

export function assessVmPressure(
  snapshot: VmPressureSnapshot,
  thresholds: VmPressureThresholds = {
    maxDiskUsedRatio: 0.8,
    minMemoryAvailableRatio: 0.15,
  }
): { allowLocalBacktest: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (snapshot.diskUsedRatio >= thresholds.maxDiskUsedRatio) {
    reasons.push(`disk utilization ${(snapshot.diskUsedRatio * 100).toFixed(1)}%`);
  }
  if (snapshot.memoryAvailableRatio <= thresholds.minMemoryAvailableRatio) {
    reasons.push(`available memory ${(snapshot.memoryAvailableRatio * 100).toFixed(1)}%`);
  }
  return { allowLocalBacktest: reasons.length === 0, reasons };
}

export async function readVmPressure(path = process.cwd()): Promise<VmPressureSnapshot> {
  const [filesystem, memory] = await Promise.all([
    statfs(resolve(path)),
    readFile('/proc/meminfo', 'utf8'),
  ]);
  const totalBlocks = Number(filesystem.blocks);
  const availableBlocks = Number(filesystem.bavail);
  const totalMemory = Number(/^MemTotal:\s+(\d+)\s+kB$/m.exec(memory)?.[1]);
  const availableMemory = Number(/^MemAvailable:\s+(\d+)\s+kB$/m.exec(memory)?.[1]);
  if (
    !Number.isFinite(totalBlocks) || totalBlocks <= 0 ||
    !Number.isFinite(availableBlocks) ||
    !Number.isFinite(totalMemory) || totalMemory <= 0 ||
    !Number.isFinite(availableMemory)
  ) throw new Error('Unable to read VM pressure metrics');
  return {
    diskUsedRatio: 1 - availableBlocks / totalBlocks,
    memoryAvailableRatio: availableMemory / totalMemory,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  loadScriptEnvironment();
  const result = assessVmPressure(await readVmPressure());
  console.log(JSON.stringify(result));
  if (!result.allowLocalBacktest) process.exitCode = 2;
}