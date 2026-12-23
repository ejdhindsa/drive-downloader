import type { DatabaseSync } from 'node:sqlite';
import { MIB } from '../consts';
import type { DuplicateMatch, Job, LifetimeStats } from '../types';
import { closeDatabase, openDatabase } from './database';

// Small files finish before a connection reaches full speed, so their rates mean nothing.
const MIN_BYTES_FOR_SPEED = 20 * MIB;

function withoutHash(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.hash = '';
  return url.toString();
}

/** Every completed transfer, kept after the job itself leaves the queue. */
export class TransferHistory {
  private db: DatabaseSync | null;

  constructor(private readonly dataDir: string) {
    this.db = openDatabase(dataDir);
  }

  record(job: Job): void {
    const sourceUrl = job.sources?.[job.url]?.url;
    this.db
      ?.prepare(
        `INSERT OR REPLACE INTO transfers
           (id, url, source_url, filename, destination, hoster, bytes, download_ms, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        job.id,
        withoutHash(job.url),
        sourceUrl ? withoutHash(sourceUrl) : null,
        job.resolvedFilename ?? job.url,
        job.destinationRemote,
        job.resolverName ?? 'Direct',
        job.sizeBytes ?? 0,
        job.downloadMs ?? 0,
        job.finishedAt ?? new Date().toISOString(),
      );
  }

  /** Counts finished jobs from before this table existed. */
  backfill(jobs: Job[]): void {
    const known = this.db?.prepare('SELECT 1 FROM transfers WHERE id = ?');
    for (const job of jobs) {
      if (job.status !== 'completed' || known?.get(job.id)) continue;
      this.record({ ...job, sizeBytes: job.sizeBytes ?? job.progress.bytesTotal });
    }
  }

  /** `source_url` catches a folder link that was queued before and expanded into its files. */
  findCompleted(rawUrl: string): DuplicateMatch | undefined {
    const url = withoutHash(rawUrl);
    const row = this.db
      ?.prepare(
        `SELECT filename, destination, finished_at FROM transfers
         WHERE url = ? OR source_url = ? ORDER BY finished_at DESC LIMIT 1`,
      )
      .get(url, url) as
      | { filename: string; destination: string; finished_at: string }
      | undefined;
    return row
      ? {
          url: rawUrl,
          state: 'completed',
          filename: row.filename,
          destination: row.destination,
          finishedAt: row.finished_at,
        }
      : undefined;
  }

  lifetime(now = Date.now()): LifetimeStats {
    const get = <T>(sql: string, ...params: Array<string | number>) =>
      (this.db?.prepare(sql).get(...params) ?? null) as T | null;
    const totals = get<{ transfers: number; bytes: number; firstAt: string | null }>(
      `SELECT COUNT(*) AS transfers, COALESCE(SUM(bytes), 0) AS bytes, MIN(finished_at) AS firstAt
       FROM transfers`,
    );
    const recent = get<{ transfers: number; bytes: number }>(
      `SELECT COUNT(*) AS transfers, COALESCE(SUM(bytes), 0) AS bytes
       FROM transfers WHERE finished_at >= ?`,
      new Date(now - 30 * 86_400_000).toISOString(),
    );
    return {
      transfers: totals?.transfers ?? 0,
      bytes: totals?.bytes ?? 0,
      firstAt: totals?.firstAt ?? null,
      last30Days: recent ?? { transfers: 0, bytes: 0 },
      largest: get('SELECT filename, bytes FROM transfers ORDER BY bytes DESC LIMIT 1'),
      fastest: get(
        `SELECT filename, bytes * 1000.0 / download_ms AS bytesPerSec FROM transfers
         WHERE bytes >= ? AND download_ms > 0 ORDER BY bytesPerSec DESC LIMIT 1`,
        MIN_BYTES_FOR_SPEED,
      ),
      busiestDay: get(
        `SELECT substr(finished_at, 1, 10) AS date, COUNT(*) AS transfers FROM transfers
         GROUP BY date ORDER BY transfers DESC, date DESC LIMIT 1`,
      ),
      hosters: (this.db
        ?.prepare(
          `SELECT hoster AS name, COUNT(*) AS transfers, SUM(bytes) AS bytes FROM transfers
           GROUP BY hoster ORDER BY bytes DESC LIMIT 6`,
        )
        .all()
        .map((row) => ({ ...row })) ?? []) as LifetimeStats['hosters'],
    };
  }

  close(): void {
    if (!this.db) return;
    this.db = null;
    closeDatabase(this.dataDir);
  }
}
