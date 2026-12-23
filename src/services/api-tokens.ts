import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ApiTokenInfo } from '../types';
import { closeDatabase, openDatabase } from './database';

const TOKEN_PATTERN = /^dd_[A-Za-z0-9_-]{43}$/;
const MAX_TOKENS = 20;

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/** Only hashes are stored, so a token can be shown once and never again. */
export class ApiTokenStore {
  private readonly db: DatabaseSync;

  constructor(private readonly dataDir: string) {
    this.db = openDatabase(dataDir);
  }

  list(): ApiTokenInfo[] {
    return this.db
      .prepare(
        `SELECT id, name, hint, created_at AS createdAt, last_used_at AS lastUsedAt
         FROM api_tokens ORDER BY created_at DESC`,
      )
      .all() as unknown as ApiTokenInfo[];
  }

  create(rawName: string | undefined): { token: string; info: ApiTokenInfo } {
    const name = String(rawName ?? '').trim();
    if (!name || name.length > 40) throw new Error('Token names need 1 to 40 characters');
    if (this.list().length >= MAX_TOKENS) {
      throw new Error(`You can keep up to ${MAX_TOKENS} tokens. Revoke one first.`);
    }
    const token = `dd_${crypto.randomBytes(32).toString('base64url')}`;
    const info: ApiTokenInfo = {
      id: crypto.randomUUID(),
      name,
      hint: token.slice(-4),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    };
    this.db
      .prepare('INSERT INTO api_tokens (id, name, hint, hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(info.id, info.name, info.hint, hashToken(token), info.createdAt);
    return { token, info };
  }

  verify(authorization: string | undefined): boolean {
    const token = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1] ?? '';
    if (!TOKEN_PATTERN.test(token)) return false;
    return (
      this.db
        .prepare('UPDATE api_tokens SET last_used_at = ? WHERE hash = ?')
        .run(new Date().toISOString(), hashToken(token)).changes > 0
    );
  }

  revoke(id: string): boolean {
    return this.db.prepare('DELETE FROM api_tokens WHERE id = ?').run(id).changes > 0;
  }

  close(): void {
    closeDatabase(this.dataDir);
  }
}
