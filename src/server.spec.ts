import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from './config';
import { ResolverRegistry } from './resolvers/registry';
import type { ResolverContext } from './resolvers/types';
import { buildApp } from './server';
import { JobQueueManager } from './services/queue';
import { JobStore } from './services/store';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function listen(inspectUrls: ResolverRegistry['inspectUrls']): Promise<string> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-server-'));
  const config: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    rcloneRoot: 'gdrive:Media',
    rcloneConfig: path.join(tmpDir, 'rclone.conf'),
    stagingDir: path.join(tmpDir, 'staging'),
    dataDir: path.join(tmpDir, 'data'),
    maxConcurrentJobs: 1,
    minFreeDiskBytes: 1024,
    maxExtractBytes: 1024 ** 3,
    downloadProxy: '',
    jellyfinUrl: '',
    jellyfinApiKey: '',
    rcloneRcUrl: '',
  };
  const registry = new ResolverRegistry();
  registry.inspectUrls = inspectUrls;
  const queue = new JobQueueManager(config, new JobStore(config.dataDir), registry);
  await queue.init();
  const { app, closeSseClients } = await buildApp({ config, queue, logger: false });
  await app.listen({ port: 0, host: '127.0.0.1' });
  cleanups.push(async () => {
    closeSseClients();
    await queue.shutdown();
    await app.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}

function postInspect(base: string, signal?: AbortSignal): Promise<Response> {
  return fetch(`${base}/api/inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ urls: ['https://example.com/a.zip'] }),
    signal,
  });
}

describe('POST /api/inspect over a real socket', () => {
  it('does not abort while the client is still connected', async () => {
    let abortedDuringInspect: boolean | undefined;
    const base = await listen(async (_urls, ctx) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      abortedDuringInspect = ctx.signal.aborted;
      return { items: [], warnings: [] };
    });

    const res = await postInspect(base);
    expect(res.status).toBe(200);
    expect(abortedDuringInspect).toBe(false);
  });

  it('aborts the lookup when the client disconnects', async () => {
    const started = deferred();
    const aborted = deferred();
    const base = await listen(async (_urls: string[], ctx: ResolverContext) => {
      ctx.signal.addEventListener('abort', () => aborted.resolve(), { once: true });
      started.resolve();
      await aborted.promise;
      return { items: [], warnings: [] };
    });

    const client = new AbortController();
    const pending = postInspect(base, client.signal).catch(() => undefined);
    await started.promise;
    client.abort();
    await pending;
    await expect(aborted.promise).resolves.toBeUndefined();
  });
});
