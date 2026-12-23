import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { PresetStore } from './presets';

let dir: string;
let presets: PresetStore;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-presets-'));
  presets = new PresetStore(dir);
});
afterEach(async () => {
  presets.close();
  await fs.rm(dir, { recursive: true, force: true });
});

it('saves, replaces by name, finds and removes presets', () => {
  const first = presets.save({ name: 'Movies', path: '/Movies/', options: { renameMedia: true } });
  const second = presets.save({ name: 'movies', path: 'Movies/4K', options: { mode: 'direct' } });

  expect(second.id).toBe(first.id);
  expect(presets.list()).toEqual([second]);
  expect(presets.find('MOVIES')).toMatchObject({
    path: 'Movies/4K',
    options: { mode: 'direct', conflictPolicy: 'skip', renameMedia: false },
  });
  expect(presets.remove(second.id)).toBe(true);
  expect(presets.list()).toEqual([]);
});

it('rejects empty names, missing folders and path traversal', () => {
  expect(() => presets.save({ name: ' ', path: 'Movies' })).toThrow(/1 to 40/);
  expect(() => presets.save({ name: 'x' })).toThrow(/Choose a destination/);
  expect(() => presets.save({ name: 'x', path: 'Movies/../..' })).toThrow(/Invalid path/);
});
