import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { organizeMediaFiles, planMediaName } from './media-naming';
import { listRemainingFiles } from './rclone';
import { createTmdbLookup } from './tmdb';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

async function tree(files: string[]): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-media-'));
  dirs.push(dir);
  for (const file of files) {
    await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fs.writeFile(path.join(dir, file), file);
  }
  return dir;
}

describe('planMediaName', () => {
  it.each([
    ['Dune.Part.Two.2024.2160p.WEB-DL.x265.mkv', 'Dune Part Two (2024)/Dune Part Two (2024).mkv'],
    ['blade runner 2049 (2017) 1080p.mp4', 'Blade Runner 2049 (2017)/Blade Runner 2049 (2017).mp4'],
    ['2001.A.Space.Odyssey.1968.mkv', '2001 A Space Odyssey (1968)/2001 A Space Odyssey (1968).mkv'],
    ['Severance.S02E03.1080p.mkv', 'Severance/Season 02/Severance S02E03.mkv'],
    ['The.Office.2005.S01E01.mkv', 'The Office (2005)/Season 01/The Office (2005) S01E01.mkv'],
    ['Firefly 1x05.avi', 'Firefly/Season 01/Firefly S01E05.avi'],
    ['Show.S01E01E02.mkv', 'Show/Season 01/Show S01E01-E02.mkv'],
  ])('%s', async (name, expected) => {
    expect((await planMediaName(name))?.path).toBe(expected);
  });

  it.each(['holiday-video.mp4', 'archive.zip', 'S01E01.mkv'])('leaves %s alone', async (name) => {
    expect(await planMediaName(name)).toBeNull();
  });
});

describe('organizeMediaFiles', () => {
  const quiet = { onLog: () => {} };

  it('moves videos with their subtitles and leaves samples and other files', async () => {
    const dir = await tree([
      'Show.S01.1080p/S01E01.mkv',
      'Show.S01.1080p/S01E01.en.srt',
      'Show.S01.1080p/Sample/show.s01e01.sample.mkv',
      'Show.S01.1080p/info.nfo',
    ]);
    await organizeMediaFiles(dir, { ...quiet, createFolders: true });
    expect(await listRemainingFiles(dir)).toEqual([
      'Show.S01.1080p/Sample/show.s01e01.sample.mkv',
      'Show.S01.1080p/info.nfo',
      'Show/Season 01/Show S01E01.en.srt',
      'Show/Season 01/Show S01E01.mkv',
    ]);
  });

  it('never overwrites when two files want the same name', async () => {
    const dir = await tree(['Dune.2021.1080p.mkv', 'Dune.2021.720p.mkv']);
    await organizeMediaFiles(dir, { ...quiet, createFolders: false });
    expect(await listRemainingFiles(dir)).toEqual(['Dune (2021).mkv', 'Dune.2021.720p.mkv']);
  });
});

describe('TMDB lookup', () => {
  const lookupFn = async () => [{ address: '93.184.216.34' }];

  it('uses the official title, year and episode name', async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string) => {
      seen.push(url);
      return new Response(
        JSON.stringify(
          url.includes('/search/tv')
            ? { results: [{ id: 7, name: 'Severance', first_air_date: '2022-02-17' }] }
            : { name: 'Who Is Alive?' },
        ),
      );
    }) as typeof fetch;
    const lookup = createTmdbLookup('key', { fetchFn, lookupFn });
    const plan = await planMediaName('severance.s02e03.mkv', { lookup });
    expect(plan).toEqual({
      path: 'Severance (2022)/Season 02/Severance (2022) S02E03 - Who Is Alive.mkv',
      source: 'tmdb',
    });
    await planMediaName('severance.s02e03.mkv', { lookup });
    expect(seen).toHaveLength(2);
  });

  it('falls back to the filename when TMDB fails, without leaking the key', async () => {
    const errors: string[] = [];
    const fetchFn = (async (url: string) => {
      throw new Error(`boom ${url}`);
    }) as typeof fetch;
    const lookup = createTmdbLookup('s3cret', { fetchFn, lookupFn, onError: (m) => errors.push(m) });
    expect((await planMediaName('Dune.2021.mkv', { lookup }))?.source).toBe('filename');
    expect(errors[0]).toContain('[REDACTED]');
    expect(errors[0]).not.toContain('s3cret');
  });
});
