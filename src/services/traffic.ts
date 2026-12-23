import type { DatabaseSync } from 'node:sqlite';
import { GIB } from '../consts';
import type { TrafficLimit, TrafficStatus } from '../types';
import { closeDatabase, openDatabase } from './database';
import { SettingsStore } from './settings';

const FLUSH_MS = 30_000;
const WARN_AT_PERCENT = [80, 100];
const MAX_LIMIT_GB = 1_000_000;
const NO_LIMIT: TrafficLimit = { limitGb: 0, counts: 'both' };

type Direction = 'down' | 'up';

function monthOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function sanitizeTrafficLimit(raw: Partial<TrafficLimit>): TrafficLimit {
  const limitGb = Number(raw.limitGb);
  if (!Number.isFinite(limitGb) || limitGb < 0 || limitGb > MAX_LIMIT_GB) {
    throw new Error('The monthly limit must be a number of GB, or 0 for no limit');
  }
  return { limitGb, counts: raw.counts === 'down' || raw.counts === 'up' ? raw.counts : 'both' };
}

/** Counts file bytes only. Protocol overhead and other programs on the server are not included. */
export class TrafficMeter {
  private db: DatabaseSync | null;
  private readonly settings: SettingsStore;
  private pending = { down: 0, up: 0 };
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly dataDir: string,
    private readonly onWarning: (status: TrafficStatus) => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {
    this.db = openDatabase(dataDir);
    this.settings = new SettingsStore(dataDir);
  }

  /**
   * Follows one download or upload. `resumed` means the first report includes bytes from an
   * earlier run, which were counted then.
   */
  follow(direction: Direction, resumed = false): (bytesDone: number) => void {
    let last = resumed ? -1 : 0;
    return (bytesDone) => {
      // yt-dlp starts again at zero for the audio track.
      if (last >= 0) this.add(direction, bytesDone >= last ? bytesDone - last : bytesDone);
      last = bytesDone;
    };
  }

  add(direction: Direction, bytes: number): void {
    if (bytes <= 0 || !this.db) return;
    this.pending[direction] += bytes;
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { down, up } = this.pending;
    this.pending = { down: 0, up: 0 };
    if (!this.db || (down === 0 && up === 0)) return;
    this.db
      .prepare(
        `INSERT INTO traffic (month, down, up) VALUES (?, ?, ?)
         ON CONFLICT (month) DO UPDATE SET down = down + excluded.down, up = up + excluded.up`,
      )
      .run(monthOf(this.now()), Math.round(down), Math.round(up));
    this.warnWhenCrossed();
  }

  setLimit(raw: Partial<TrafficLimit>): TrafficStatus {
    this.settings.set('traffic-limit', sanitizeTrafficLimit(raw));
    this.settings.set('traffic-warned', null);
    return this.status();
  }

  status(): TrafficStatus {
    const month = monthOf(this.now());
    const row = this.db?.prepare('SELECT down, up FROM traffic WHERE month = ?').get(month) as
      | { down: number; up: number }
      | undefined;
    const down = (row?.down ?? 0) + this.pending.down;
    const up = (row?.up ?? 0) + this.pending.up;
    const limit = this.settings.get<TrafficLimit>('traffic-limit') ?? NO_LIMIT;
    const counted = { down, up, both: down + up }[limit.counts];
    return {
      ...limit,
      month,
      downBytes: down,
      upBytes: up,
      countedBytes: counted,
      percent: limit.limitGb > 0 ? Math.round((counted / (limit.limitGb * GIB)) * 1000) / 10 : null,
    };
  }

  private warnWhenCrossed(): void {
    const status = this.status();
    if (status.percent === null) return;
    const crossed = WARN_AT_PERCENT.filter((level) => status.percent! >= level).pop();
    if (!crossed) return;
    const warned = this.settings.get<{ month: string; level: number } | null>('traffic-warned');
    if (warned?.month === status.month && warned.level >= crossed) return;
    this.settings.set('traffic-warned', { month: status.month, level: crossed });
    this.onWarning(status);
  }

  close(): void {
    if (!this.db) return;
    this.flush();
    this.db = null;
    this.settings.close();
    closeDatabase(this.dataDir);
  }
}
