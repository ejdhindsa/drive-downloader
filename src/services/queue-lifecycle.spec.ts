import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
