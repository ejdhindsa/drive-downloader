import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DATABASE_FILENAME = 'drive-downloader.db';

const MIGRATIONS = [
  `CREATE TABLE jobs (
     id TEXT PRIMARY KEY,
     position INTEGER NOT NULL,
     data TEXT NOT NULL
   );
   CREATE INDEX jobs_position ON jobs (position);`,
  `CREATE TABLE transfers (
     id TEXT PRIMARY KEY,
     url TEXT NOT NULL,
     source_url TEXT,
     filename TEXT NOT NULL,
     destination TEXT NOT NULL,
     hoster TEXT NOT NULL,
     bytes INTEGER NOT NULL,
     download_ms INTEGER NOT NULL,
     finished_at TEXT NOT NULL
   );
   CREATE INDEX transfers_url ON transfers (url);
   CREATE INDEX transfers_source_url ON transfers (source_url);`,
  `CREATE TABLE presets (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     path TEXT NOT NULL,
     options TEXT NOT NULL
   );`,
  `CREATE TABLE api_tokens (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     hint TEXT NOT NULL,
     hash TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL,
     last_used_at TEXT
   );`,
  `ALTER TABLE transfers ADD COLUMN upload_ms INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE transfers ADD COLUMN uploaded_path TEXT;
   ALTER TABLE transfers ADD COLUMN request TEXT;
   CREATE INDEX transfers_finished_at ON transfers (finished_at);
   CREATE TABLE settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );
   CREATE TABLE traffic (
     month TEXT PRIMARY KEY,
     down INTEGER NOT NULL,
     up INTEGER NOT NULL
   );`,
];

const openDatabases = new Map<string, { db: DatabaseSync; refs: number }>();

function migrate(db: DatabaseSync): void {
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as {
    user_version: number;
  };
  for (let next = version; next < MIGRATIONS.length; next += 1) {
    db.exec(`BEGIN; ${MIGRATIONS[next]} PRAGMA user_version = ${next + 1}; COMMIT;`);
  }
}

/** One connection per file, shared by every store in the process. Pair with `closeDatabase`. */
export function openDatabase(dataDir: string): DatabaseSync {
  const filePath = path.join(dataDir, DATABASE_FILENAME);
  const existing = openDatabases.get(filePath);
  if (existing) {
    existing.refs += 1;
    return existing.db;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(filePath);
  fs.chmodSync(filePath, 0o600);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  migrate(db);
  openDatabases.set(filePath, { db, refs: 1 });
  return db;
}

export function closeDatabase(dataDir: string): void {
  const filePath = path.join(dataDir, DATABASE_FILENAME);
  const entry = openDatabases.get(filePath);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;
  openDatabases.delete(filePath);
  entry.db.close();
}

export function inTransaction(db: DatabaseSync, work: () => void): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    work();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
