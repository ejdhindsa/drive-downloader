import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { Job } from '../types';
import { TransferHistory } from './history';

const MB = 1024 ** 2;

it('adds up transfers, and ignores tiny files when naming the fastest', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-lifetime-'));
  const history = new TransferHistory(dir);
  try {
    expect(history.lifetime()).toMatchObject({ transfers: 0, bytes: 0, fastest: null, hosters: [] });

    const record = (id: string, hoster: string, sizeBytes: number, downloadMs: number, finishedAt: string) =>
      history.record({
        id,
        url: `https://example.com/${id}`,
        resolvedFilename: id,
        resolverName: hoster,
        destinationRemote: 'gdrive:Media/Movies',
        sizeBytes,
        downloadMs,
        finishedAt,
        headers: [] as Job['headers'],
      } as Job);
    record('tiny', 'Direct', 1000, 1, '2026-01-01T10:00:00.000Z');
    record('big', 'Gofile', 900 * MB, 90_000, '2026-01-02T10:00:00.000Z');
    record('quick', 'Gofile', 100 * MB, 2_000, '2026-01-02T11:00:00.000Z');

    const stats = history.lifetime();
    expect(stats).toMatchObject({
      transfers: 3,
      bytes: 1000 * MB + 1000,
      firstAt: '2026-01-01T10:00:00.000Z',
      largest: { filename: 'big', bytes: 900 * MB },
      fastest: { filename: 'quick', bytesPerSec: 50 * MB },
      busiestDay: { date: '2026-01-02', transfers: 2 },
    });
    expect(stats.hosters[0]).toEqual({ name: 'Gofile', transfers: 2, bytes: 1000 * MB });
  } finally {
    history.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
