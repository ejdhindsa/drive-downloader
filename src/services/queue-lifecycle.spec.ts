import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findDriveUrl } from './rclone';
import { type QueueHarness, createQueueHarness, waitFor } from '../testing/harness';

const URL_A = 'https://93.184.216.34/a.bin';

let harness: QueueHarness;
afterEach(() => harness.close());

describe('restarting the server', () => {
  async function interruptDownload(): Promise<string> {
    const internals = harness.queue as unknown as {
      runAria2c: (...args: unknown[]) => Promise<void>;
    };
    let started = false;
    internals.runAria2c = async (...args) => {
      const [dir, signal] = [args[3] as string, args[4] as AbortSignal];
      await fs.writeFile(path.join(dir, 'a.bin.aria2'), 'partial');
      started = true;
      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error('Cancelled'))),
      );
    };
    const [job] = await harness.enqueue({ urls: [URL_A] });
    await waitFor(() => started);
    await harness.queue.shutdown();
    return job.id;
  }

  it('continues an interrupted download in the same staging folder', async () => {
    harness = await createQueueHarness();
    const id = await interruptDownload();
    const run = harness.queue.getJob(id)!.stagingRun!;

    await harness.restart();
    await harness.waitForStatus(id, 'completed');
    expect(await harness.log('aria2c')).toContain(`--dir=${harness.config.stagingDir}/${id}/${run}`);
    expect(await fs.readdir(harness.config.stagingDir)).toEqual([]);
  });

  it('uploads files that were already downloaded without fetching them again', async () => {
    harness = await createQueueHarness();
    const internals = harness.queue as unknown as {
      uploadStagedFiles: (job: unknown, dir: string, signal: AbortSignal) => Promise<void>;
    };
    let uploading = false;
    internals.uploadStagedFiles = async (_job, _dir, signal) => {
      uploading = true;
      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error('Cancelled'))),
      );
    };
    const [job] = await harness.enqueue({ urls: [URL_A] });
    await waitFor(() => uploading);
    await harness.queue.shutdown();
    await harness.restart();
    await harness.waitForStatus(job.id, 'completed');

    expect((await harness.log('aria2c')).trim().split('\n')).toHaveLength(1);
    expect(await fs.readdir(path.join(harness.stubDir, 'drive'))).toEqual(['a.bin']);
  });

  it('removes staging folders no job owns and leaves everything else alone', async () => {
    harness = await createQueueHarness();
    const id = await interruptDownload();
    const run = harness.queue.getJob(id)!.stagingRun!;
    const staging = harness.config.stagingDir;
    const orphan = '11111111-2222-3333-4444-555555555555';
    await fs.mkdir(path.join(staging, orphan, 'old'), { recursive: true });
    await fs.mkdir(path.join(staging, id, 'stale-run'), { recursive: true });
    await fs.mkdir(path.join(staging, 'someone-elses-files'));

    const hold = new Promise<void>(() => {});
    const { JobQueueManager } = await import('./queue');
    const { JobStore } = await import('./store');
    const queue = new JobQueueManager(harness.config, new JobStore(harness.config.dataDir));
    (queue as unknown as { runJob: () => Promise<void> }).runJob = () => hold;
    await queue.init();

    expect((await fs.readdir(staging)).sort()).toEqual([id, 'someone-elses-files'].sort());
    expect(await fs.readdir(path.join(staging, id))).toEqual([run]);
  });

  it('fails jobs whose credentials were only in memory', async () => {
    harness = await createQueueHarness();
    const internals = harness.queue as unknown as { runAria2c: () => Promise<void> };
    internals.runAria2c = () => new Promise(() => {});
    const [job] = await harness.enqueue({
      urls: [URL_A],
      headers: [{ name: 'Cookie', value: 'session=1' }],
    });
    await harness.waitForStatus(job.id, 'downloading');
    await harness.restart();

    expect(harness.queue.getJob(job.id)?.status).toBe('failed');
    expect(harness.queue.getJob(job.id)?.error).toContain('never saved to disk');
    await expect(harness.queue.retryJob(job.id)).rejects.toThrow(/never saved to disk/);
  });
});

describe('separate download and upload limits', () => {
  it('starts the next download while uploads are busy, and stops when uploads pile up', async () => {
    harness = await createQueueHarness({
      config: { maxConcurrentJobs: 1, maxConcurrentUploads: 1 },
    });
    const uploads = new Map<string, () => void>();
    (
      harness.queue as unknown as { moveToDrive: (job: { id: string }) => Promise<void> }
    ).moveToDrive = (job) => new Promise((resolve) => uploads.set(job.id, resolve));

    const jobs = await harness.enqueue({
      urls: [1, 2, 3].map((n) => `https://93.184.216.34/${n}.bin`),
    });
    const [first, second, third] = jobs.map((j) => j.id);

    await waitFor(() => uploads.has(first));
    await waitFor(() => harness.queue.getJob(second)?.phaseLabel === 'Waiting for an upload slot');
    expect(harness.queue.getJob(third)?.status).toBe('queued');
    expect([...uploads.keys()]).toEqual([first]);

    uploads.get(first)!();
    await waitFor(() => uploads.has(second));
    uploads.get(second)!();
    await waitFor(() => uploads.has(third));
    uploads.get(third)!();
    await harness.waitForStatus(third, 'completed');
  });

  it('gives the slot to the next job when a waiting upload is cancelled', async () => {
    harness = await createQueueHarness({
      config: { maxConcurrentJobs: 2, maxConcurrentUploads: 1 },
    });
    const uploads = new Map<string, () => void>();
    (
      harness.queue as unknown as { moveToDrive: (job: { id: string }) => Promise<void> }
    ).moveToDrive = (job) => new Promise((resolve) => uploads.set(job.id, resolve));
    const jobs = await harness.enqueue({
      urls: [1, 2, 3].map((n) => `https://93.184.216.34/${n}.bin`),
    });

    await waitFor(() => uploads.size === 1);
    const waiting = () =>
      harness.queue.listJobs().find((j) => j.phaseLabel === 'Waiting for an upload slot');
    await waitFor(() => Boolean(waiting()));
    const cancelled = waiting()!.id;
    await harness.queue.cancelJob(cancelled);
    await harness.waitForStatus(cancelled, 'cancelled');

    [...uploads.values()][0]();
    await waitFor(() => uploads.size === 2);
    [...uploads.values()][1]();
    await waitFor(
      () => harness.queue.listJobs().filter((j) => j.status === 'completed').length === 2,
    );
    expect(uploads.has(cancelled)).toBe(false);
    expect(jobs).toHaveLength(3);
  });
});

describe('automatic retries', () => {
  const attempts = async () => (await harness.log('aria2c')).trim().split('\n').length;

  it('retries a temporary failure up to the limit, then fails', async () => {
    harness = await createQueueHarness({
      config: { autoRetryLimit: 5, autoRetryDelaysMs: [1] },
    });
    await fs.writeFile(path.join(harness.stubDir, 'aria2c.fail'), '[ERROR] status=503\n');
    const [job] = await harness.enqueue({ urls: [URL_A] });

    const failed = await harness.waitForStatus(job.id, 'failed');
    expect(await attempts()).toBe(6);
    expect(failed.autoRetries).toBe(5);

    await fs.rm(path.join(harness.stubDir, 'aria2c.fail'));
    await harness.queue.retryJob(job.id);
    expect((await harness.waitForStatus(job.id, 'completed')).autoRetries).toBeUndefined();
  });

  it('does not retry a dead link', async () => {
    harness = await createQueueHarness({
      config: { autoRetryLimit: 5, autoRetryDelaysMs: [1] },
    });
    await fs.writeFile(path.join(harness.stubDir, 'aria2c.fail'), '[ERROR] status=404\n');
    const [job] = await harness.enqueue({ urls: [URL_A] });
    await harness.waitForStatus(job.id, 'failed');
    expect(await attempts()).toBe(1);
  });

  it('waits between attempts, and "Top" starts the retry at once', async () => {
    harness = await createQueueHarness({
      config: { autoRetryLimit: 5, autoRetryDelaysMs: [60_000] },
    });
    await fs.writeFile(path.join(harness.stubDir, 'aria2c.fail'), '[ERROR] status=503\n');
    const [job] = await harness.enqueue({ urls: [URL_A] });
    await waitFor(() => harness.queue.getJob(job.id)?.autoRetries === 1);
    await fs.rm(path.join(harness.stubDir, 'aria2c.fail'));

    const waiting = harness.queue.getJob(job.id)!;
    expect(waiting.status).toBe('queued');
    expect(waiting.phaseLabel).toContain('Retry 1 of 5');
    expect(Date.parse(waiting.notBefore!)).toBeGreaterThan(Date.now() + 50_000);

    await harness.queue.prioritizeJob(job.id);
    await harness.waitForStatus(job.id, 'completed');
  });
});

describe('scheduled start', () => {
  it('holds the job until its start time without blocking others', async () => {
    harness = await createQueueHarness();
    const [later] = await harness.enqueue({
      urls: [URL_A],
      startAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const [now] = await harness.enqueue({ urls: ['https://93.184.216.34/now.bin'] });

    await harness.waitForStatus(now.id, 'completed');
    expect(harness.queue.getJob(later.id)).toMatchObject({
      status: 'queued',
      phaseLabel: 'Scheduled',
    });
  });

  it('starts by itself when the time comes', async () => {
    harness = await createQueueHarness();
    const startAt = Date.now() + 200;
    const [job] = await harness.enqueue({
      urls: [URL_A],
      startAt: new Date(startAt).toISOString(),
    });
    const done = await harness.waitForStatus(job.id, 'completed');
    expect(Date.parse(done.startedAt!)).toBeGreaterThanOrEqual(startAt);
  });

  it('starts at once for a past time and rejects bad ones', async () => {
    harness = await createQueueHarness();
    const [job] = await harness.enqueue({ urls: [URL_A], startAt: '2020-01-01T00:00:00Z' });
    await harness.waitForStatus(job.id, 'completed');
    await expect(harness.enqueue({ urls: [URL_A], startAt: 'soon' })).rejects.toThrow(/valid date/);
    await expect(
      harness.enqueue({ urls: [URL_A], startAt: '2999-01-01T00:00:00Z' }),
    ).rejects.toThrow(/within 30 days/);
  });
});

describe('checksums', () => {
  // SHA-256 of "payload", which the aria2c stub writes.
  const GOOD = '239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5';

  it('uploads a file that matches and logs the check', async () => {
    harness = await createQueueHarness();
    const [job] = await harness.enqueue({ urls: [URL_A], checksum: GOOD });
    const done = await harness.waitForStatus(job.id, 'completed');
    expect(done.logs.some((line) => line.includes('Checksum verified (sha256'))).toBe(true);
  });

  it('never uploads a damaged file and downloads it afresh on retry', async () => {
    harness = await createQueueHarness({
      config: { autoRetryLimit: 1, autoRetryDelaysMs: [1] },
    });
    const [job] = await harness.enqueue({ urls: [URL_A], checksum: 'a'.repeat(64) });
    const failed = await harness.waitForStatus(job.id, 'failed');
    expect(failed.errorInfo?.code).toBe('checksum');
    expect(await harness.log('rclone')).not.toContain(' move ');
    const dirs = [...(await harness.log('aria2c')).matchAll(/--dir=(\S+)/g)].map((m) => m[1]);
    expect(new Set(dirs).size).toBe(2);
  });
});

describe('duplicate detection', () => {
  it('reports links that are queued or were downloaded, unless told to allow them', async () => {
    harness = await createQueueHarness();
    const [job] = await harness.enqueue({ urls: [URL_A] });
    await expect(harness.enqueue({ urls: [URL_A] })).rejects.toMatchObject({
      duplicates: [{ url: URL_A, state: 'active' }],
    });

    await harness.waitForStatus(job.id, 'completed');
    await harness.queue.clearFinished();
    await expect(harness.enqueue({ urls: [`${URL_A}#t=1`] })).rejects.toMatchObject({
      duplicates: [{ state: 'completed', filename: 'a.bin', destination: 'gdrive:Media/Movies' }],
    });

    const again = await harness.enqueue({ urls: [URL_A, URL_A], allowDuplicates: true });
    expect(again).toHaveLength(1);
  });

  it('checks Drive before downloading, not after', async () => {
    harness = await createQueueHarness();
    await fs.writeFile(path.join(harness.stubDir, 'remote-files'), 'a.bin\n');
    const [job] = await harness.enqueue({ urls: [URL_A] });
    const failed = await harness.waitForStatus(job.id, 'failed');
    expect(failed.errorInfo?.code).toBe('already-exists');
    expect(await harness.log('aria2c')).toBe('');
  });
});

describe('media renaming', () => {
  it('creates library folders at the top level but only renames inside a chosen subfolder', async () => {
    harness = await createQueueHarness();
    const url = 'https://93.184.216.34/Dune.2021.1080p.mkv';
    const [top] = await harness.enqueue({ urls: [url], renameMedia: true });
    const done = await harness.waitForStatus(top.id, 'completed');
    expect(done.resolvedFilename).toBe('Dune (2021).mkv');

    const other = 'https://93.184.216.34/Heat.1995.mkv';
    const [nested] = await harness.enqueue({
      urls: [other],
      renameMedia: true,
      existingSubfolder: 'Classics',
    });
    await harness.waitForStatus(nested.id, 'completed');
    const drive = await fs.readdir(path.join(harness.stubDir, 'drive'), { recursive: true });
    expect(drive.sort()).toEqual(['Dune (2021)', 'Dune (2021)/Dune (2021).mkv', 'Heat (1995).mkv']);
  });
});

describe('undoing a removal', () => {
  it('restores removed and cleared jobs in their original order', async () => {
    harness = await createQueueHarness();
    const ids: string[] = [];
    for (const n of [1, 2, 3]) {
      const [job] = await harness.enqueue({ urls: [`https://93.184.216.34/${n}.bin`] });
      await harness.waitForStatus(job.id, 'completed');
      ids.unshift(job.id);
    }
    const listed = () => harness.queue.listJobs().map((j) => j.id);

    await harness.queue.deleteJob(ids[1]);
    expect(listed()).toEqual([ids[0], ids[2]]);
    expect(await harness.queue.restoreJobs([ids[1]])).toBe(1);
    expect(listed()).toEqual(ids);

    expect(await harness.queue.restoreJobs(await harness.queue.clearFinished())).toBe(3);
    expect(listed()).toEqual(ids);
    expect(await harness.queue.restoreJobs(ids)).toBe(0);
  });
});

describe('opening the upload in Drive', () => {
  const uploadedPath = async (body: Parameters<QueueHarness['enqueue']>[0]) => {
    const [job] = await harness.enqueue(body);
    return (await harness.waitForStatus(job.id, 'completed')).uploadedPath;
  };

  it('remembers the file, including its new name after a collision', async () => {
    harness = await createQueueHarness();
    expect(await uploadedPath({ urls: [URL_A] })).toBe('a.bin');
    await fs.writeFile(path.join(harness.stubDir, 'remote-files'), 'a.bin\n');
    expect(
      await uploadedPath({ urls: [URL_A], conflictPolicy: 'rename', allowDuplicates: true }),
    ).toBe('a (1).bin');
  });

  it('links to the item by its Drive id and rejects anything else', async () => {
    harness = await createQueueHarness();
    const stub = path.join(harness.stubDir, 'lsjson');
    const link = () => findDriveUrl(harness.config, 'gdrive:Media/Movies/a.bin');

    expect(await link()).toBeNull();
    await fs.writeFile(stub, '{"ID":"1AbCdEfGhIjKl","IsDir":false}');
    expect(await link()).toBe('https://drive.google.com/file/d/1AbCdEfGhIjKl/view');
    await fs.writeFile(stub, '{"ID":"1AbCdEfGhIjKl","IsDir":true}');
    expect(await link()).toBe('https://drive.google.com/drive/folders/1AbCdEfGhIjKl');
    await fs.writeFile(stub, '{"ID":"../../evil?x"}');
    expect(await link()).toBeNull();
  });
});

describe('transfers finished before the upgrade', () => {
  it('count towards stats and duplicates after importing jobs.json', async () => {
    harness = await createQueueHarness();
    const [job] = await harness.enqueue({ urls: [URL_A] });
    const done = await harness.waitForStatus(job.id, 'completed');
    await harness.queue.shutdown();

    const { sizeBytes: _size, downloadMs: _ms, ...legacy } = done;
    const { dataDir } = harness.config;
    await fs.rm(dataDir, { recursive: true });
    await fs.mkdir(dataDir);
    const progress = { ...legacy.progress, bytesTotal: 500 };
    await fs.writeFile(path.join(dataDir, 'jobs.json'), JSON.stringify([{ ...legacy, progress }]));

    await harness.restart();
    expect(harness.queue.getHistory().lifetime()).toMatchObject({ transfers: 1, bytes: 500 });
    await expect(harness.enqueue({ urls: [URL_A] })).rejects.toThrow(/already downloaded/);
  });
});

describe('a history write that fails', () => {
  it('still completes the job and frees its slot', async () => {
    harness = await createQueueHarness();
    const internals = harness.queue as unknown as { history: { record: () => void } };
    internals.history.record = () => {
      throw new Error('disk full');
    };
    const [first] = await harness.enqueue({ urls: [URL_A] });
    await harness.waitForStatus(first.id, 'completed');
    const [second] = await harness.enqueue({ urls: ['https://93.184.216.34/b.bin'] });
    await harness.waitForStatus(second.id, 'completed');
  });
});

describe('the step a job stopped at', () => {
  it('records a download failure and an upload failure separately', async () => {
    harness = await createQueueHarness();
    const downloadFail = path.join(harness.stubDir, 'aria2c.fail');
    await fs.writeFile(downloadFail, '[ERROR] status=404\n');
    const [first] = await harness.enqueue({ urls: [URL_A] });
    expect((await harness.waitForStatus(first.id, 'failed')).stoppedAt).toBe('downloading');

    await fs.rm(downloadFail);
    await fs.writeFile(path.join(harness.stubDir, 'rclone.fail'), 'storageQuotaExceeded\n');
    await harness.queue.retryJob(first.id);
    await waitFor(() => {
      const job = harness.queue.getJob(first.id);
      return job?.status === 'failed' && job.stoppedAt === 'uploading';
    });
    expect(harness.queue.getJob(first.id)?.errorInfo?.code).toBe('drive-full');
  });
});
