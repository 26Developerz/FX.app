import { afterEach, describe, expect, test } from 'bun:test';
import type { Storage } from '@google-cloud/storage';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { escapeCsv } from '../src/scripts/archive-executions';
import { uploadArchives, type ArchiveManifestWriter } from '../src/scripts/upload-archives';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })
  ));
});

describe('archive jobs', () => {
  test('escapes CSV delimiters and quotes without changing scalar values', () => {
    expect(escapeCsv('plain')).toBe('plain');
    expect(escapeCsv('a,b')).toBe('"a,b"');
    expect(escapeCsv('say "hello"')).toBe('"say ""hello"""');
    expect(escapeCsv(null)).toBe('');
  });

  test('skips safely when no archive directory exists', async () => {
    const missingDirectory = join(tmpdir(), `missing-fx-archive-${Date.now()}`);
    expect(await uploadArchives({
      bucketName: 'archive-bucket',
      archiveDirectory: missingDirectory,
    })).toEqual({ uploaded: [], skipped: false });
  });

  test('verifies uploads and retains local archive files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fx-archive-'));
    temporaryDirectories.push(directory);
    const file = 'broker_executions_prior_90d_2026-07-30.csv.gz';
    const filePath = join(directory, file);
    await writeFile(filePath, 'archive');
    const uploads: string[] = [];
    let uploadMetadata: Record<string, unknown> | undefined;
    const manifests: Array<{ objectName: string; sha256: string; sizeBytes: number }> = [];
    const sha256 = createHash('sha256').update('archive').digest('hex');
    const storage = {
      bucket: () => ({
        upload: async (_source: string, options: {
          destination: string;
          metadata: Record<string, unknown>;
        }) => {
          uploads.push(options.destination);
          uploadMetadata = options.metadata;
        },
        file: () => ({
          getMetadata: async () => [{
            size: '7',
            metadata: { sha256, sizeBytes: '7' },
          }],
        }),
      }),
    } as unknown as Storage;
    const manifestWriter: ArchiveManifestWriter = {
      markVerified: async (record) => { manifests.push(record); },
      markLocalDeleted: async () => { throw new Error('Unexpected local deletion'); },
      close: async () => {},
    };

    expect(await uploadArchives({
      bucketName: 'archive-bucket',
      archiveDirectory: directory,
      storage,
      manifestWriter,
    })).toEqual({
      uploaded: [`database_archives/${file}`],
      skipped: false,
    });
    expect(uploads).toEqual([`database_archives/${file}`]);
    expect(uploadMetadata).toMatchObject({
      metadata: { sha256, sizeBytes: '7' },
    });
    expect(manifests).toEqual([{
      objectName: `database_archives/${file}`,
      sha256,
      sizeBytes: 7,
      artifactType: 'DATABASE_EXPORT',
      localPath: filePath,
    }]);
    expect(await readFile(filePath, 'utf8')).toBe('archive');
  });
});