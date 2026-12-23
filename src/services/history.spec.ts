import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIB } from '../consts';
import type { Job } from '../types';
import { TransferHistory } from './history';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-history-'));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe('history', () => {
  let history: TransferHistory;
  beforeEach(() => {
    history = new TransferHistory(dir);
  });
  afterEach(() => history.close());

  const record = (id: string, job: Partial<Job> = {}) =>
    history.record({
      id,
      url: `https://example.com/${id}`,
      resolvedFilename: `${id}.mkv`,
      destinationRemote: 'gdrive:Media/Movies/4K',
      mode: 'staged',
      autoExtract: false,
      headers: [],
      sizeBytes: 100 * MIB,
      downloadMs: 1000,
      uploadMs: 2000,
      finishedAt: '2026-03-02T12:00:00.000Z',
      ...job,
    } as Job);

  it('searches literally, newest first', () => {
    record('old_one', { finishedAt: '2026-01-01T12:00:00.000Z' });
    record('new-one');
    expect(history.search().entries.map((e) => e.filename)).toEqual(['new-one.mkv', 'old_one.mkv']);
    expect(history.search('d_o')).toMatchObject({ total: 1, entries: [{ id: 'old_one' }] });
    expect(history.search('%')).toEqual({ total: 0, entries: [] });
    expect(history.search('movies').total).toBe(2);
  });

  it('repeats a transfer with its settings, unless it needed a login', () => {
    record('film', { conflictPolicy: 'rename', renameMedia: true });
    expect(history.buildRepeat('film', 'gdrive:Media')).toMatchObject({
      urls: ['https://example.com/film'],
      folder: 'Movies',
      existingSubfolder: '4K',
      conflictPolicy: 'rename',
      renameMedia: true,
      autoExtract: false,
      allowDuplicates: true,
    });

    record('secret', { headers: [{ name: 'Cookie', value: '[REDACTED]' }] });
    record('mine', { url: 'upload:mine.mkv', origin: 'upload' });
    const byId = new Map(history.search().entries.map((e) => [e.id, e.canRepeat]));
    expect([byId.get('film'), byId.get('secret'), byId.get('mine')]).toEqual([true, false, false]);
    expect(() => history.buildRepeat('secret', 'gdrive:Media')).toThrow(/login/);
  });

  it('sums up one year', () => {
    record('a', { finishedAt: '2026-03-01T12:00:00.000Z' });
    record('b', { finishedAt: '2026-03-02T12:00:00.000Z', sizeBytes: 900 * MIB });
    record('c', { finishedAt: '2026-03-03T12:00:00.000Z', destinationRemote: 'gdrive:Media/Shows' });
    record('d', { finishedAt: '2026-07-09T12:00:00.000Z' });
    record('other', { finishedAt: '2025-07-09T12:00:00.000Z' });

    expect(history.yearReview(2026, 'gdrive:Media')).toMatchObject({
      years: [2026, 2025],
      transfers: 4,
      bytes: 1200 * MIB,
      activeDays: 4,
      longestStreakDays: 3,
      busiestMonth: { month: 3, transfers: 3 },
      topFolder: { path: 'Movies/4K', transfers: 3 },
      largest: { filename: 'b.mkv' },
    });
    expect(history.yearReview(2020, 'gdrive:Media')).toMatchObject({ transfers: 0, largest: null });
    expect(history.typicalSpeeds().uploadBytesPerSec).toBeCloseTo((1300 * MIB) / 10);
  });
});
