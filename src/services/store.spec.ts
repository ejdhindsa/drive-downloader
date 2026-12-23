import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JobStore, verifyWritableDirectory } from './store';
import type { Job } from '../types';

function makeJob(id: string, status: Job['status']): Job {
  return {
    id,
    url: `https://93.184.216.34/${id}.mkv`,
    folder: 'Movies',
    subfolder: '',
    destinationRemote: 'gdrive:Media/Movies',
    mode: 'staged',
    autoExtract: false,
    autoRefreshJellyfin: false,
    headers: [],
    status,
    phaseLabel: status,
    progress: {
      percent: 0,
      bytesDone: 0,
      bytesTotal: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
    },
    logs: [],
    createdAt: new Date().toISOString(),
  };
}

describe('JobStore & directory checks', () => {
  let dataDir: string;
  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-store-'));
  });
  afterEach(() => fs.rm(dataDir, { recursive: true, force: true }));

  async function reopen(store: JobStore): Promise<Job[]> {
    store.close();
    const next = new JobStore(dataDir);
    const jobs = await next.init();
    next.close();
    return jobs;
  }

  it('keeps unfinished jobs on trim, preserves order and never stores raw credentials', async () => {
    const store = new JobStore(dataDir);
    await store.init();

    const finished = Array.from({ length: 210 }, (_, i) => makeJob(`fin-${i}`, 'completed'));
    const head = makeJob('head', 'paused');
    head.headers = [{ name: 'Cookie', value: 'raw-secret' }];
    await store.save([head, ...finished, makeJob('tail', 'paused')]);

    const jobs = await reopen(store);
    expect(jobs).toHaveLength(202);
    expect(jobs.map((j) => j.id).slice(0, 2)).toEqual(['head', 'fin-0']);
    expect(jobs.at(-1)?.id).toBe('tail');
    expect(jobs[0].headers[0].value).toBe('[REDACTED]');
    const files = await fs.readdir(dataDir);
    for (const file of files) {
      expect(await fs.readFile(path.join(dataDir, file), 'latin1')).not.toContain('raw-secret');
    }
  });

  it('removes deleted jobs and updates changed ones', async () => {
    const store = new JobStore(dataDir);
    await store.init();
    const [a, b, c] = ['a', 'b', 'c'].map((id) => makeJob(id, 'completed'));
    await store.save([a, b, c]);
    await store.save([c, { ...a, phaseLabel: 'Changed' }]);

    const jobs = await reopen(store);
    expect(jobs.map((j) => [j.id, j.phaseLabel])).toEqual([
      ['c', 'completed'],
      ['a', 'Changed'],
    ]);
  });

  it('imports an existing jobs.json once and keeps the original file', async () => {
    const legacy = path.join(dataDir, 'jobs.json');
    await fs.writeFile(legacy, JSON.stringify([makeJob('old', 'completed')]));

    const store = new JobStore(dataDir);
    expect((await store.init()).map((j) => j.id)).toEqual(['old']);
    expect(await fs.readdir(dataDir)).toContain('jobs.json.migrated');
    await store.save([]);
    expect(await reopen(store)).toEqual([]);
  });

  it('moves a corrupt jobs.json aside and starts empty', async () => {
    await fs.writeFile(path.join(dataDir, 'jobs.json'), '{not valid json');
    const store = new JobStore(dataDir);
    expect(await store.init()).toEqual([]);
    store.close();

    const corrupt = (await fs.readdir(dataDir)).find((n) => n.startsWith('jobs.json.corrupt-'));
    expect(await fs.readFile(path.join(dataDir, corrupt!), 'utf8')).toBe('{not valid json');
  });

  it('fails fast with a PUID/PGID message when a directory is not writable', async () => {
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      return;
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-perm-'));
    const readOnlyDir = path.join(tmpDir, 'readonly');
    try {
      await fs.mkdir(readOnlyDir, { recursive: true });
      await fs.chmod(readOnlyDir, 0o555);

      await expect(verifyWritableDirectory(readOnlyDir, 'STAGING_DIR')).rejects.toThrow(
        /STAGING_DIR.*not writable\/deletable.*PUID\/PGID/,
      );
    } finally {
      await fs.chmod(readOnlyDir, 0o755).catch(() => {});
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
