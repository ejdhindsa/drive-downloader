import fs from 'node:fs/promises';
import path from 'node:path';
import { listRemainingFiles } from './rclone';

const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.avi', '.mov', '.webm', '.m4v', '.wmv', '.ts', '.m2ts', '.mpg', '.mpeg',
]);
const SUBTITLE_EXTENSIONS = new Set(['.srt', '.ass', '.ssa', '.sub', '.idx', '.vtt']);
const EPISODE = /^(.*?)[ ._-]*\bS(\d{1,2})[ ._-]?E(\d{1,3})(?:-?E(\d{1,3}))?\b/i;
const EPISODE_X = /^(.+?)[ ._-]+(\d{1,2})x(\d{2,3})\b/i;
const SEASON_ONLY = /^(.+?)[ ._-]+(?:S\d{1,2}\b|Season[ ._-]*\d{1,2}\b)/i;
const TITLE_AND_YEAR = /^(.+)[ ._([-]+((?:19|20)\d{2})(?=[ ._)\]-]|$)/;

export type ParsedMedia =
  | { kind: 'movie'; title: string; year: number }
  | {
      kind: 'episode';
      title: string;
      year?: number;
      season: number;
      episode: number;
      lastEpisode?: number;
    };

export interface MediaMatch {
  title: string;
  year?: number;
  episodeTitle?: string;
}

export type MediaLookup = (media: ParsedMedia) => Promise<MediaMatch | null>;

export interface MediaNamePlan {
  /** Path relative to the library folder, e.g. `Dune (2021)/Dune (2021).mkv`. */
  path: string;
  source: 'tmdb' | 'filename';
}

function cleanTitle(raw: string): string {
  const spaced = raw
    .replace(/^\[[^\]]*\]/, '')
    .replace(/[._]+/g, ' ')
    .replace(/[\s([-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const isShouting = spaced === spaced.toUpperCase();
  if (spaced !== spaced.toLowerCase() && !(isShouting && spaced.includes(' '))) return spaced;
  return spaced.toLowerCase().replace(/(^|\s)\p{L}/gu, (ch) => ch.toUpperCase());
}

function splitYear(raw: string): { title: string; year?: number } {
  const match = TITLE_AND_YEAR.exec(raw);
  return match
    ? { title: cleanTitle(match[1]), year: Number(match[2]) }
    : { title: cleanTitle(raw) };
}

/** `context` holds folder or archive names, for files called just `S01E02.mkv`. */
export function parseMediaName(filename: string, context: string[] = []): ParsedMedia | null {
  const stem = path.basename(filename, path.extname(filename));

  const episode = EPISODE.exec(stem) ?? EPISODE_X.exec(stem);
  if (episode) {
    const showNames = [episode[1], ...context.map((name) => SEASON_ONLY.exec(name)?.[1] ?? '')];
    const show = showNames.map(splitYear).find(({ title }) => title);
    if (!show) return null;
    return {
      kind: 'episode',
      ...show,
      season: Number(episode[2]),
      episode: Number(episode[3]),
      lastEpisode: episode[4] ? Number(episode[4]) : undefined,
    };
  }

  for (const name of [stem, ...context]) {
    const { title, year } = splitYear(name);
    if (title && year) return { kind: 'movie', title, year };
  }
  return null;
}

function safeSegment(name: string): string {
  return name
    .replace(/\s*:\s*/g, ' - ')
    .replace(/[<>"/\\|?*\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[-\s.]+|[\s.]+$/g, '')
    .slice(0, 150)
    .trim();
}

export async function planMediaName(
  filename: string,
  opts: { context?: string[]; lookup?: MediaLookup } = {},
): Promise<MediaNamePlan | null> {
  const extension = path.extname(filename).toLowerCase();
  if (!VIDEO_EXTENSIONS.has(extension)) return null;
  const parsed = parseMediaName(filename, opts.context);
  if (!parsed) return null;

  const match = (await opts.lookup?.(parsed)) ?? null;
  const year = match?.year ?? parsed.year;
  const title = safeSegment(match?.title ?? parsed.title);
  if (!title) return null;
  const name = year ? `${title} (${year})` : title;
  const source = match ? 'tmdb' : 'filename';

  if (parsed.kind === 'movie') return { path: `${name}/${name}${extension}`, source };

  const pad = (n: number) => String(n).padStart(2, '0');
  const range = parsed.lastEpisode ? `-E${pad(parsed.lastEpisode)}` : '';
  const code = `S${pad(parsed.season)}E${pad(parsed.episode)}${range}`;
  const episodeTitle = match?.episodeTitle ? ` - ${safeSegment(match.episodeTitle)}` : '';
  return {
    path: `${name}/Season ${pad(parsed.season)}/${name} ${code}${episodeTitle}${extension}`,
    source,
  };
}

function isSample(file: string): boolean {
  return /(?:^|[ ._\-/])sample(?:[ ._\-/]|$)/i.test(file);
}

/** Renames every recognised video under `rootDir`, with its subtitles. Other files stay put. */
export async function organizeMediaFiles(
  rootDir: string,
  opts: {
    context?: string[];
    lookup?: MediaLookup;
    /** False when the user already chose a show or movie folder, so only filenames change. */
    createFolders: boolean;
    onLog: (line: string) => void;
  },
): Promise<string[]> {
  const files = await listRemainingFiles(rootDir);
  const taken = new Set(files);
  const renamed: string[] = [];

  const move = async (from: string, to: string) => {
    if (from === to) return true;
    if (taken.has(to)) {
      opts.onLog(`Kept "${from}" because "${to}" is already taken`);
      return false;
    }
    await fs.mkdir(path.dirname(path.join(rootDir, to)), { recursive: true });
    await fs.rename(path.join(rootDir, from), path.join(rootDir, to));
    taken.delete(from);
    taken.add(to);
    opts.onLog(`Renamed "${from}" -> "${to}"`);
    return true;
  };

  for (const file of files) {
    if (!VIDEO_EXTENSIONS.has(path.extname(file).toLowerCase()) || isSample(file)) continue;
    const folders = path.dirname(file).split(path.sep).filter((part) => part !== '.');
    const plan = await planMediaName(path.basename(file), {
      lookup: opts.lookup,
      context: [...folders.reverse(), ...(opts.context ?? [])],
    });
    if (!plan) {
      opts.onLog(`Kept "${file}": no title and year, or season and episode, in its name`);
      continue;
    }

    const target = opts.createFolders ? plan.path : path.basename(plan.path);
    if (!(await move(file, target))) continue;
    renamed.push(target);

    const oldStem = file.slice(0, -path.extname(file).length);
    const newStem = target.slice(0, -path.extname(target).length);
    for (const sidecar of files) {
      if (!SUBTITLE_EXTENSIONS.has(path.extname(sidecar).toLowerCase())) continue;
      if (sidecar.startsWith(`${oldStem}.`)) {
        await move(sidecar, `${newStem}${sidecar.slice(oldStem.length)}`);
      }
    }
  }
  return renamed;
}
