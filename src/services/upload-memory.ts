import fs from 'node:fs/promises';
import { MIB } from '../consts';
import { readMemoryStats } from './system-stats';

const MAX_TRANSFERS = 4;
const BASE_MIB = 31;
const MEMORY_SHARE = 0.25;

interface UploadProfile {
  chunkMib: number;
  /** Peak memory per file in flight, measured with rclone 1.76 against a Drive remote. */
  costMib: number;
  readAhead: boolean;
}

const PROFILES: UploadProfile[] = [
  { chunkMib: 64, costMib: 135, readAhead: true },
  { chunkMib: 32, costMib: 88, readAhead: true },
  { chunkMib: 16, costMib: 47, readAhead: true },
  { chunkMib: 8, costMib: 39, readAhead: true },
  { chunkMib: 8, costMib: 23, readAhead: false },
];

export interface UploadTuning {
  args: string[];
  chunkMib: number;
  transfers: number;
}

/** Larger chunks upload faster, but rclone holds each one in memory for every file in flight. */
export function planUpload(
  availableBytes: number,
  opts: { files: number; maxUploads: number },
): UploadTuning {
  const budgetMib = (availableBytes * MEMORY_SHARE) / MIB / Math.max(1, opts.maxUploads);
  const wanted = Math.min(MAX_TRANSFERS, Math.max(1, opts.files));
  const costOf = (profile: UploadProfile, transfers: number) =>
    BASE_MIB + transfers * profile.costMib;

  const smallest = PROFILES[PROFILES.length - 1];
  const profile = PROFILES.find((p) => costOf(p, wanted) <= budgetMib) ?? smallest;
  let transfers = wanted;
  while (transfers > 1 && costOf(profile, transfers) > budgetMib) transfers -= 1;

  return {
    chunkMib: profile.chunkMib,
    transfers,
    args: [
      '--transfers', String(transfers),
      '--drive-chunk-size', `${profile.chunkMib}M`,
      ...(profile.readAhead ? [] : ['--buffer-size', '0']),
    ],
  };
}

async function readNumber(filePath: string): Promise<number> {
  return Number.parseInt(await fs.readFile(filePath, 'utf8').catch(() => ''), 10);
}

/** What the server has free, or less when the container itself has a memory limit. */
export async function readAvailableMemory(): Promise<number> {
  const { totalBytes, usedBytes } = await readMemoryStats();
  const [limit, used, details] = await Promise.all([
    readNumber('/sys/fs/cgroup/memory.max'),
    readNumber('/sys/fs/cgroup/memory.current'),
    fs.readFile('/sys/fs/cgroup/memory.stat', 'utf8').catch(() => ''),
  ]);
  // Cached files count as used, but the kernel drops them as soon as a program needs the room.
  const cached = Number(/^inactive_file (\d+)$/m.exec(details)?.[1] ?? 0);
  const free = totalBytes - usedBytes;
  return Number.isFinite(limit) && Number.isFinite(used)
    ? Math.min(free, Math.max(0, limit - used + cached))
    : free;
}
