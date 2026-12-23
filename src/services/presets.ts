import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { DestinationPreset, PresetOptions } from '../types';
import { sanitizeRelativePath } from '../utils/security';
import { closeDatabase, openDatabase } from './database';
import { sanitizeYtDlpFormat, sanitizeYtDlpOptions } from './ytdlp';

const MAX_PRESETS = 30;

function sanitizeOptions(raw: PresetOptions = {}): PresetOptions {
  return {
    mode: raw.mode === 'direct' ? 'direct' : 'staged',
    conflictPolicy:
      raw.conflictPolicy === 'overwrite' || raw.conflictPolicy === 'rename'
        ? raw.conflictPolicy
        : 'skip',
    ytDlpFormat: sanitizeYtDlpFormat(raw.ytDlpFormat),
    ytDlpOptions: sanitizeYtDlpOptions(raw.ytDlpOptions),
    autoExtract: Boolean(raw.autoExtract),
    autoRefreshJellyfin: Boolean(raw.autoRefreshJellyfin),
    renameMedia: Boolean(raw.renameMedia),
  };
}

export class PresetStore {
  private readonly db: DatabaseSync;

  constructor(private readonly dataDir: string) {
    this.db = openDatabase(dataDir);
  }

  list(): DestinationPreset[] {
    const rows = this.db.prepare('SELECT id, name, path, options FROM presets ORDER BY name COLLATE NOCASE').all();
    return (rows as Array<{ id: string; name: string; path: string; options: string }>).map(
      (row) => ({ ...row, options: JSON.parse(row.options) as PresetOptions }),
    );
  }

  /** By id, or by name so the CLI can say `--preset Movies`. */
  find(idOrName: string): DestinationPreset | undefined {
    const wanted = idOrName.trim().toLowerCase();
    return this.list().find((p) => p.id === wanted || p.name.toLowerCase() === wanted);
  }

  /** Saving under an existing name replaces that preset. */
  save(input: { name?: string; path?: string; options?: PresetOptions }): DestinationPreset {
    const name = String(input.name ?? '').trim();
    if (!name || name.length > 40) throw new Error('Preset names need 1 to 40 characters');
    const path = sanitizeRelativePath(input.path);
    if (!path) throw new Error('Choose a destination folder for the preset');

    const existing = this.find(name);
    if (!existing && this.list().length >= MAX_PRESETS) {
      throw new Error(`You can keep up to ${MAX_PRESETS} presets`);
    }
    const preset = {
      id: existing?.id ?? crypto.randomUUID(),
      name,
      path,
      options: sanitizeOptions(input.options),
    };
    this.db
      .prepare(
        `INSERT INTO presets (id, name, path, options) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, path = excluded.path, options = excluded.options`,
      )
      .run(preset.id, preset.name, preset.path, JSON.stringify(preset.options));
    return preset;
  }

  remove(id: string): boolean {
    return this.db.prepare('DELETE FROM presets WHERE id = ?').run(id).changes > 0;
  }

  close(): void {
    closeDatabase(this.dataDir);
  }
}
