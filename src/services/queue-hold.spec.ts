import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type QueueHarness, createQueueHarness, waitFor } from '../testing/harness';

const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://93.184.216.34/${i}.bin`);

let harness: QueueHarness;
beforeEach(async () => {
  harness = await createQueueHarness();
});
afterEach(() => harness.close());

/** Holds the first download open until `finish` is called or it is aborted. */
function blockFirstDownload() {
  const internals = harness.queue as unknown as {
    runAria2c: (...args: unknown[]) => Promise<void>;
  };
  const original = internals.runAria2c.bind(harness.queue);
  const state = { started: false, finish: () => {} };
  internals.runAria2c = async (...args) => {
    internals.runAria2c = original;
    const [dir, signal] = [args[3] as string, args[4] as AbortSignal];
    await fs.writeFile(path.join(dir, '0.bin.aria2'), 'partial');
    await new Promise<void>((resolve, reject) => {
      state.finish = resolve;
      signal.addEventListener('abort', () => reject(new Error('Cancelled')));
      state.started = true;
    });
    await fs.rm(path.join(dir, '0.bin.aria2'));
    await original(...args);
  };
  return state;
}

it('finishes what is running and starts nothing new', async () => {
  const download = blockFirstDownload();
  const [first, second] = await harness.enqueue({ urls: urls(2) });
  await waitFor(() => download.started);

  harness.queue.holdQueue('finish');
  download.finish();
  await harness.waitForStatus(first.id, 'completed');
  expect(harness.queue.getJob(second.id)!.status).toBe('queued');

  harness.queue.releaseHold();
  await harness.waitForStatus(second.id, 'completed');
});

it('stops a download, survives a restart, and continues in the same folder', async () => {
  const download = blockFirstDownload();
  const [{ id }] = await harness.enqueue({ urls: urls(1) });
  await waitFor(() => download.started);
  const { stagingRun } = harness.queue.getJob(id)!;

  harness.queue.holdQueue('pause');
  await harness.waitForStatus(id, 'queued');
  await harness.queue.shutdown();
  await harness.restart();
  expect(harness.queue.getState().hold).toBe('pause');
  expect(harness.queue.getJob(id)).toMatchObject({ status: 'queued', stagingRun });

  harness.queue.releaseHold();
  await harness.waitForStatus(id, 'completed');
  expect(await harness.log('aria2c')).toContain(`--dir=${harness.config.stagingDir}/${id}/${stagingRun}`);
});

it('checks waiting links early, and reports only lasting problems', async () => {
  harness.queue.holdQueue('finish');
  const respond = async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/gone')) return new Response(null, { status: 404 });
    if (url.includes('/busy')) return new Response(null, { status: 503 });
    return new Response(null, { headers: { 'content-length': '5000' } });
  };
  const resolveUrl = harness.registry.resolveUrl.bind(harness.registry);
  harness.registry.resolveUrl = (url, ctx) =>
    Object.getPrototypeOf(harness.registry).resolveUrl.call(harness.registry, url, {
      ...ctx,
      fetchFn: respond as typeof fetch,
    });
  const [fine, gone, busy] = await harness.enqueue({
    urls: ['fine.bin', 'gone.bin', 'busy.bin'].map((name) => `https://93.184.216.34/${name}`),
  });
  const checkOf = (id: string) => harness.queue.getJob(id)?.linkCheck;
  await waitFor(() => checkOf(busy.id)?.files !== undefined || checkOf(busy.id)?.problem !== undefined);

  expect(checkOf(fine.id)).toEqual({ sizeBytes: 5000, files: 1 });
  expect(checkOf(gone.id)?.problem?.code).toBe('gone');
  expect(checkOf(busy.id)?.problem).toBeUndefined();

  harness.registry.resolveUrl = resolveUrl;
  harness.queue.releaseHold();
  await harness.waitForStatus(gone.id, 'completed');
  expect(checkOf(gone.id)?.problem).toBeUndefined();
});
