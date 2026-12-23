import { expect, it } from 'vitest';
import type { Job } from '../api/types';
import { estimateQueue } from './queueEstimate';

const speeds = { download: 10, upload: 5 };
const job = (status: Job['status'], size: number, extra: Partial<Job> = {}): Job =>
  ({
    status,
    mode: 'staged',
    linkCheck: size > 0 ? { sizeBytes: size } : undefined,
    progress: { percent: 0, bytesDone: 0, bytesTotal: 0, speedBytesPerSec: 0, etaSeconds: null },
    ...extra,
  }) as Job;
const progress = (bytesDone: number, bytesTotal: number) => ({
  progress: { percent: 0, bytesDone, bytesTotal, speedBytesPerSec: 0, etaSeconds: null },
});

it('adds both steps for one file, and overlaps them for many', () => {
  expect(estimateQueue([job('queued', 100)], speeds)?.seconds).toBe(30);
  const four = Array.from({ length: 4 }, () => job('queued', 100));
  expect(estimateQueue(four, speeds)?.seconds).toBe(90);
});

it('counts only what is left of running transfers', () => {
  expect(estimateQueue([job('uploading', 0, progress(75, 100))], speeds)?.seconds).toBe(5);
  expect(estimateQueue([job('downloading', 0, progress(50, 100))], speeds)?.seconds).toBe(25);
  expect(estimateQueue([job('queued', 100, { downloadComplete: true })], speeds)?.seconds).toBe(20);
});

it('leaves out later, paused and unknown jobs, and says how many it does not know', () => {
  const later = new Date(Date.now() + 60_000).toISOString();
  const jobs = [
    job('queued', 100),
    job('queued', 0),
    job('queued', 100, { notBefore: later }),
    job('paused', 100),
    job('completed', 100),
  ];
  expect(estimateQueue(jobs, speeds)).toEqual({ seconds: 30, unknownSizes: 1 });
  expect(estimateQueue([job('queued', 0)], speeds)).toBeNull();
  expect(estimateQueue([job('queued', 100)], { download: 10, upload: 0 })).toBeNull();
});
