import type { DatabaseSync } from 'node:sqlite';
import { closeDatabase, openDatabase } from './database';

/** Small values the server keeps between restarts, stored as JSON. */
export class SettingsStore {
  private db: DatabaseSync | null;

  constructor(private readonly dataDir: string) {
    this.db = openDatabase(dataDir);
  }

  get<T>(key: string): T | undefined {
    const row = this.db?.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  set(key: string, value: unknown): void {
    this.db
      ?.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, JSON.stringify(value));
  }

  close(): void {
    if (!this.db) return;
    this.db = null;
    closeDatabase(this.dataDir);
  }
}
