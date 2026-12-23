import type { DatabaseSync } from 'node:sqlite';
import type { DuplicateMatch, Job } from '../types';
import { closeDatabase, openDatabase } from './database';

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

  close(): void {
    if (!this.db) return;
    this.db = null;
    closeDatabase(this.dataDir);
  }
}
