import type { DatabaseSync } from 'node:sqlite';
import { MIB } from '../consts';
import type {
  CreateJobsRequest,
  DuplicateMatch,
  HistoryEntry,
  Job,
  LifetimeStats,
  YearReview,
} from '../types';
import { closeDatabase, openDatabase } from './database';

// Small files finish before a connection reaches full speed, so their rates mean nothing.
const MIN_BYTES_FOR_SPEED = 20 * MIB;
const RECENT_TRANSFERS = 20;
const NIGHT_ENDS_AT_HOUR = 5;
const HISTORY_PAGE_SIZE = 50;

/** The settings needed to queue a finished transfer again. */
type SavedRequest = Pick<
  CreateJobsRequest,
  | 'urls'
  | 'mode'
  | 'conflictPolicy'
  | 'ytDlpFormat'
  | 'ytDlpOptions'
  | 'autoExtract'
  | 'autoRefreshJellyfin'
  | 'renameMedia'
  | 'customFilename'
  | 'sources'
>;

function describeRequest(job: Job): SavedRequest | null {
  if (job.origin === 'upload' || job.headers.length > 0) return null;
  return {
    urls: job.partUrls ?? [job.url],
    mode: job.mode,
    conflictPolicy: job.conflictPolicy,
    ytDlpFormat: job.ytDlpFormat,
    ytDlpOptions: job.ytDlpOptions,
    autoExtract: job.autoExtract,
    autoRefreshJellyfin: job.autoRefreshJellyfin,
    renameMedia: job.renameMedia,
    customFilename: job.customFilename,
    sources: job.sources,
  };
}

interface TransferRow {
  id: string;
  url: string;
  filename: string;
  destination: string;
  hoster: string;
  bytes: number;
  finished_at: string;
  uploaded_path: string | null;
  request: string | null;
}

/** Rows from before the settings were saved can be repeated with the defaults. */
function canRepeat(row: Pick<TransferRow, 'url' | 'request'>): boolean {
  return /^https?:/.test(row.url) && row.request !== 'null';
}

function longestStreak(days: string[]): number {
  let longest = 0;
  let current = 0;
  let previous = Number.NaN;
  for (const day of days) {
    const index = Date.parse(`${day}T00:00:00Z`) / 86_400_000;
    current = index === previous + 1 ? current + 1 : 1;
    longest = Math.max(longest, current);
    previous = index;
  }
  return longest;
}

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
           (id, url, source_url, filename, destination, hoster, bytes, download_ms, finished_at,
            upload_ms, uploaded_path, request)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        job.uploadMs ?? 0,
        job.uploadedPath ?? null,
        JSON.stringify(describeRequest(job)),
      );
  }

  /** Newest first. `query` matches the name, the folder or the link. */
  search(query = '', offset = 0): { entries: HistoryEntry[]; total: number } {
    const pattern = `%${query.trim().replace(/[!%_]/g, '!$&')}%`;
    const where = `WHERE filename LIKE ?1 ESCAPE '!' OR destination LIKE ?1 ESCAPE '!'
                   OR url LIKE ?1 ESCAPE '!'`;
    const count = this.db?.prepare(`SELECT COUNT(*) AS n FROM transfers ${where}`).get(pattern) as
      | { n: number }
      | undefined;
    const rows = (this.db
      ?.prepare(
        `SELECT id, url, filename, destination, hoster, bytes, finished_at, request
         FROM transfers ${where} ORDER BY finished_at DESC, id LIMIT ${HISTORY_PAGE_SIZE} OFFSET ?2`,
      )
      .all(pattern, Math.max(0, Math.trunc(offset) || 0)) ?? []) as unknown as TransferRow[];
    return {
      total: count?.n ?? 0,
      entries: rows.map((row) => ({
        id: row.id,
        url: row.url,
        filename: row.filename,
        destination: row.destination,
        hoster: row.hoster,
        bytes: row.bytes,
        finishedAt: row.finished_at,
        canRepeat: canRepeat(row),
      })),
    };
  }

  private findRow(id: string): TransferRow | undefined {
    return this.db?.prepare('SELECT * FROM transfers WHERE id = ?').get(id) as
      | TransferRow
      | undefined;
  }

  findUpload(id: string): { destination: string; uploadedPath: string } | undefined {
    const row = this.findRow(id);
    return row && { destination: row.destination, uploadedPath: row.uploaded_path ?? '' };
  }

  /** `rcloneRoot` turns the stored remote path back into the folder the user picked. */
  buildRepeat(id: string, rcloneRoot: string): CreateJobsRequest {
    const row = this.findRow(id);
    if (!row) throw new Error('That transfer is not in the history');
    if (!canRepeat(row)) throw new Error('This link needs a login or came from your device');
    if (!row.destination.startsWith(`${rcloneRoot}/`)) {
      throw new Error(`The folder ${row.destination} is outside ${rcloneRoot}`);
    }
    const [folder, ...subfolders] = row.destination.slice(rcloneRoot.length + 1).split('/');
    const saved: SavedRequest = row.request
      ? (JSON.parse(row.request) as SavedRequest)
      : { urls: [row.url], mode: 'staged', autoExtract: true, autoRefreshJellyfin: true };
    return { ...saved, folder, existingSubfolder: subfolders.join('/'), allowDuplicates: true };
  }

  /** Bytes per second over recent transfers, or null when there is nothing to go by. */
  typicalSpeeds(): { downloadBytesPerSec: number | null; uploadBytesPerSec: number | null } {
    const speedOf = (column: 'download_ms' | 'upload_ms') => {
      const row = this.db
        ?.prepare(
          `SELECT SUM(bytes) * 1000.0 / SUM(ms) AS speed FROM (
             SELECT bytes, ${column} AS ms FROM transfers WHERE bytes >= ? AND ${column} > 0
             ORDER BY finished_at DESC LIMIT ${RECENT_TRANSFERS})`,
        )
        .get(MIN_BYTES_FOR_SPEED) as { speed: number | null } | undefined;
      return row?.speed ?? null;
    };
    return { downloadBytesPerSec: speedOf('download_ms'), uploadBytesPerSec: speedOf('upload_ms') };
  }

  yearReview(year: number, rcloneRoot: string): YearReview {
    const local = (format: string) => `strftime('${format}', finished_at, 'localtime')`;
    const all = <T>(sql: string, ...params: Array<string | number>) =>
      (this.db?.prepare(sql).all(...params) ?? []).map((row) => ({ ...row })) as T[];
    const inYear = `FROM transfers WHERE ${local('%Y')} = ?`;
    const key = String(year);

    const [totals] = all<{ transfers: number; bytes: number; night: number }>(
      `SELECT COUNT(*) AS transfers, COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CAST(${local('%H')} AS INTEGER) < ${NIGHT_ENDS_AT_HOUR}), 0) AS night
       ${inYear}`,
      key,
    );
    const days = all<{ day: string }>(
      `SELECT DISTINCT ${local('%Y-%m-%d')} AS day ${inYear} ORDER BY day`,
      key,
    ).map((row) => row.day);
    const months = all<{ month: number; transfers: number; bytes: number }>(
      `SELECT CAST(${local('%m')} AS INTEGER) AS month, COUNT(*) AS transfers, SUM(bytes) AS bytes
       ${inYear} GROUP BY month ORDER BY transfers DESC, month`,
      key,
    );
    const [weekday] = all<{ weekday: number; transfers: number }>(
      `SELECT CAST(${local('%w')} AS INTEGER) AS weekday, COUNT(*) AS transfers
       ${inYear} GROUP BY weekday ORDER BY transfers DESC LIMIT 1`,
      key,
    );
    const [hoster] = all<{ name: string; transfers: number }>(
      `SELECT hoster AS name, COUNT(*) AS transfers ${inYear}
       GROUP BY hoster ORDER BY transfers DESC LIMIT 1`,
      key,
    );
    const [folder] = all<{ path: string; transfers: number }>(
      `SELECT destination AS path, COUNT(*) AS transfers ${inYear}
       GROUP BY destination ORDER BY transfers DESC LIMIT 1`,
      key,
    );
    const [largest] = all<{ filename: string; bytes: number }>(
      `SELECT filename, bytes ${inYear} ORDER BY bytes DESC LIMIT 1`,
      key,
    );
    const [fastest] = all<{ filename: string; bytesPerSec: number }>(
      `SELECT filename, bytes * 1000.0 / download_ms AS bytesPerSec ${inYear}
       AND bytes >= ? AND download_ms > 0 ORDER BY bytesPerSec DESC LIMIT 1`,
      key,
      MIN_BYTES_FOR_SPEED,
    );
    const perMonth = Array.from({ length: 12 }, () => 0);
    for (const month of months) perMonth[month.month - 1] = month.transfers;

    return {
      year,
      years: all<{ year: string }>(
        `SELECT DISTINCT ${local('%Y')} AS year FROM transfers ORDER BY year DESC`,
      ).map((row) => Number(row.year)),
      transfers: totals?.transfers ?? 0,
      bytes: totals?.bytes ?? 0,
      activeDays: days.length,
      longestStreakDays: longestStreak(days),
      nightTransfers: totals?.night ?? 0,
      busiestMonth: months[0] ?? null,
      favouriteWeekday: weekday ?? null,
      topHoster: hoster ?? null,
      topFolder: folder
        ? { ...folder, path: folder.path.replace(`${rcloneRoot}/`, '') }
        : null,
      largest: largest ?? null,
      fastest: fastest ?? null,
      months: perMonth,
    };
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
