import { Storage } from '@google-cloud/storage';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { loadScriptEnvironment } from '../config/load-script-environment.js';
import dashboard from '../services/dashboard.js';

export interface ArchiveManifestWriter {
  markVerified(record: {
    artifactType: 'DATABASE_EXPORT';
    localPath: string;
    objectName: string;
    sha256: string;
    sizeBytes: number;
  }): Promise<void>;
  markLocalDeleted(objectName: string): Promise<void>;
  close(): Promise<void>;
}

function createPostgresManifestWriter(databaseUrl: string): ArchiveManifestWriter {
  const sql = postgres(databaseUrl, { max: 1 });
  return {
    async markVerified(record) {
      await sql`
        INSERT INTO storage_archive_manifests (
          artifact_type, local_path, object_name, sha256, size_bytes,
          state, verified_at, updated_at
        ) VALUES (
          ${record.artifactType}, ${record.localPath}, ${record.objectName}, ${record.sha256},
          ${record.sizeBytes}, 'VERIFIED', NOW(), NOW()
        )
        ON CONFLICT (object_name) DO UPDATE SET
          local_path = EXCLUDED.local_path,
          sha256 = EXCLUDED.sha256,
          size_bytes = EXCLUDED.size_bytes,
          state = 'VERIFIED',
          verified_at = NOW(),
          updated_at = NOW()
      `;
    },
    async markLocalDeleted(objectName) {
      await sql`
        UPDATE storage_archive_manifests
        SET state = 'LOCAL_DELETED', local_deleted_at = NOW(), updated_at = NOW()
        WHERE object_name = ${objectName} AND state = 'VERIFIED'
      `;
    },
    async close() {
      await sql.end();
    },
  };
}

async function acquireArchiveLock(archiveDirectory: string): Promise<(() => Promise<void>) | null> {
  const lockDirectory = resolve(archiveDirectory, '.cloud-upload.lock');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await mkdir(lockDirectory);
      await writeFile(resolve(lockDirectory, 'pid'), String(process.pid), { mode: 0o600 });
      return () => rm(lockDirectory, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let ownerIsActive = false;
      try {
        const ownerPid = Number.parseInt(
          await readFile(resolve(lockDirectory, 'pid'), 'utf8'),
          10
        );
        if (Number.isSafeInteger(ownerPid) && ownerPid > 0) {
          try {
            process.kill(ownerPid, 0);
            ownerIsActive = true;
          } catch (signalError) {
            ownerIsActive = (signalError as NodeJS.ErrnoException).code === 'EPERM';
          }
        }
      } catch {
        ownerIsActive = false;
      }
      if (ownerIsActive) return null;
      await rm(lockDirectory, { recursive: true, force: true });
    }
  }
  return null;
}

export async function uploadArchives(options: {
  bucketName?: string;
  archiveDirectory?: string;
  storage?: Storage;
  databaseUrl?: string;
  deleteLocalAfterVerify?: boolean;
  manifestWriter?: ArchiveManifestWriter;
} = {}): Promise<{ uploaded: string[]; skipped: boolean }> {
  const bucketName = options.bucketName || process.env.GCS_ARCHIVE_BUCKET?.trim();
  if (!bucketName) {
    dashboard.logExecution('[Cloud Archive] GCS_ARCHIVE_BUCKET is not configured; skipping', 'WARN');
    return { uploaded: [], skipped: true };
  }
  const archiveDirectory = resolve(
    options.archiveDirectory || process.env.ARCHIVE_DIRECTORY?.trim() || './historical_archives'
  );
  let files: string[];
  try {
    files = (await readdir(archiveDirectory)).filter((file) => file.endsWith('.csv.gz'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { uploaded: [], skipped: false };
    }
    throw error;
  }

  const releaseLock = await acquireArchiveLock(archiveDirectory);
  if (!releaseLock) {
    dashboard.logExecution('[Cloud Archive] Another upload sweep owns the archive lock; skipping', 'WARN');
    return { uploaded: [], skipped: true };
  }

  try {
    const storage = options.storage || new Storage();
    const bucket = storage.bucket(bucketName);
    const databaseUrl = options.databaseUrl || process.env.DATABASE_URL?.trim();
    if (!options.manifestWriter && !databaseUrl) {
      throw new Error('DATABASE_URL is required to record verified archives');
    }
    const manifestWriter = options.manifestWriter || createPostgresManifestWriter(databaseUrl!);
    const uploaded: string[] = [];
    try {
      for (const file of files) {
        const localFilePath = resolve(archiveDirectory, file);
        const destination = `database_archives/${basename(file)}`;
        const localSize = (await stat(localFilePath)).size;
        const sha256 = createHash('sha256');
        for await (const chunk of createReadStream(localFilePath)) sha256.update(chunk);
        const localSha256 = sha256.digest('hex');
        await bucket.upload(localFilePath, {
          destination,
          resumable: true,
          metadata: {
            cacheControl: 'no-cache',
            metadata: {
              sha256: localSha256,
              sizeBytes: String(localSize),
            },
          },
        });
        const [remoteMetadata] = await bucket.file(destination).getMetadata();
        const remoteSize = Number(remoteMetadata.size);
        const remoteSha256 = remoteMetadata.metadata?.sha256;
        if (remoteSize !== localSize || remoteSha256 !== localSha256) {
          throw new Error(`GCS size/hash verification failed for ${destination}`);
        }
        await manifestWriter.markVerified({
          artifactType: 'DATABASE_EXPORT',
          localPath: localFilePath,
          objectName: destination,
          sha256: localSha256,
          sizeBytes: localSize,
        });
        if (options.deleteLocalAfterVerify === true || process.env.DELETE_VERIFIED_LOCAL_ARCHIVES === 'true') {
          await rm(localFilePath);
          await manifestWriter.markLocalDeleted(destination);
        }
        uploaded.push(destination);
        dashboard.logExecution(
          `[Cloud Archive] Verified gs://${bucketName}/${destination} by size and SHA-256`,
          'SUCCESS'
        );
      }
      return { uploaded, skipped: false };
    } finally {
      await manifestWriter.close();
    }
  } finally {
    await releaseLock();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  loadScriptEnvironment();
  uploadArchives().catch((error) => {
    dashboard.logExecution(
      `[Cloud Archive] ${error instanceof Error ? error.message : String(error)}`,
      'ERROR'
    );
    process.exitCode = 1;
  });
}