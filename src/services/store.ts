import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Job } from '../types';
import { redactJobForOutput } from '../utils/security';
import { closeDatabase, inTransaction, openDatabase } from './database';

export const MAX_FINISHED_JOBS = 200;

export function isActiveOrQueuedStatus(status: Job['status']): boolean {
  return (
    status === 'queued' ||
    status === 'resolving' ||
    status === 'downloading' ||
    status === 'extracting' ||
    status === 'uploading'
  );
}

export function isUnfinishedStatus(status: Job['status']): boolean {
  return isActiveOrQueuedStatus(status) || status === 'paused';
}

export function trimJobHistory(jobs: Job[], maxFinished = MAX_FINISHED_JOBS): Job[] {
  let finishedCount = 0;
  return jobs.filter((job) => {
    if (isUnfinishedStatus(job.status)) {
      return true;
    }
    finishedCount += 1;
    return finishedCount <= maxFinished;
  });
}

/**
 * Verifies that `dirPath` can be created, written to, and deleted from by the current process.
 */
export async function verifyWritableDirectory(dirPath: string, label: string): Promise<void> {
  const probeName = `.write-probe-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const probePath = path.join(dirPath, probeName);
  try {
    await fs.mkdir(dirPath, { recursive: true });
    await fs.writeFile(probePath, 'ok', 'utf8');
    await fs.unlink(probePath);
  } catch (err) {
    await fs.unlink(probePath).catch(() => {});
    const uid = typeof process.getuid === 'function' ? process.getuid() : 'unknown';
    const gid = typeof process.getgid === 'function' ? process.getgid() : 'unknown';
    throw new Error(
      `${label} (${dirPath}) is not writable/deletable by uid=${uid} gid=${gid}: ${(err as Error).message}. ` +
        `Check directory ownership/permissions or set PUID/PGID to match the host directory owner.`,
    );
  }
}

export class JobStore {
  private readonly dataDir: string;
  private readonly legacyPath: string;
  private db: DatabaseSync | null = null;
  private persisted = new Map<string, { position: number; data: string }>();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.legacyPath = path.join(dataDir, 'jobs.json');
  }

  async init(): Promise<Job[]> {
    await verifyWritableDirectory(this.dataDir, 'DATA_DIR');
    this.db ??= openDatabase(this.dataDir);

    const rows = this.db.prepare('SELECT id, position, data FROM jobs ORDER BY position').all() as Array<{
      id: string;
      position: number;
      data: string;
    }>;
    this.persisted = new Map(rows.map((row) => [row.id, row]));

    const stored = rows.map((row) => JSON.parse(row.data) as Job);
    const imported = rows.length === 0 ? await this.importLegacyJobs() : [];
    const jobs = [...stored, ...imported].map(markInterrupted);
    await this.save(jobs);
    return jobs;
  }

  private async importLegacyJobs(): Promise<Job[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.legacyPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }

    let jobs: Job[] | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) jobs = parsed as Job[];
    } catch {
      // Handled below together with files that hold valid JSON of the wrong shape.
    }

    const suffix = jobs ? 'migrated' : `corrupt-${Date.now()}`;
    if (jobs) await this.save(jobs);
    else console.warn(`Could not read ${this.legacyPath}; moved aside as jobs.json.${suffix}`);
    await fs.rename(this.legacyPath, `${this.legacyPath}.${suffix}`);
    return jobs ?? [];
  }

  async save(jobs: Job[]): Promise<void> {
    if (!this.db) return;
    const next = new Map<string, { position: number; data: string }>();
    trimJobHistory(jobs).forEach((job, position) => {
      next.set(job.id, { position, data: JSON.stringify(redactJobForOutput(job)) });
    });

    try {
      const upsert = this.db.prepare(
        `INSERT INTO jobs (id, position, data) VALUES (?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET position = excluded.position, data = excluded.data`,
      );
      const remove = this.db.prepare('DELETE FROM jobs WHERE id = ?');
      inTransaction(this.db, () => {
        for (const id of this.persisted.keys()) {
          if (!next.has(id)) remove.run(id);
        }
        for (const [id, row] of next) {
          const previous = this.persisted.get(id);
          if (previous?.position === row.position && previous.data === row.data) continue;
          upsert.run(id, row.position, row.data);
        }
      });
      this.persisted = next;
    } catch (err) {
      console.error('Failed to persist jobs:', err);
    }
  }

  close(): void {
    if (!this.db) return;
    this.db = null;
    closeDatabase(this.dataDir);
  }
}

function markInterrupted(job: Job): Job {
  if (!isActiveOrQueuedStatus(job.status)) return job;
  const now = new Date().toISOString();
  return {
    ...job,
    status: 'failed',
    phaseLabel: 'Interrupted',
    error: 'Container restarted while job was in progress. Click Retry to resume.',
    finishedAt: now,
    logs: [...(job.logs ?? []), `[${now}] Interrupted by container restart`].slice(-100),
  };
}
