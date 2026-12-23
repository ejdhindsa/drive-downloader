import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { MIB } from '../consts';
import { detectCaptchaOrAntiBot } from '../resolvers/hosters/helpers';
import { categorizeFilename } from '../resolvers/page-scanner';
import { parseMediaName } from './media-naming';
import { listRemainingFiles } from './rclone';

const execFileAsync = promisify(execFile);

const PAGE_EXTENSIONS = /\.(?:x?html?|mht(?:ml)?|php|aspx?)$/i;
const PROGRAMS =
  /\.(?:exe|scr|com|pif|bat|cmd|msi|msp|ps1|vbs|vbe|js|jse|wsf|hta|lnk|jar|apk|reg|dll|dmg|pkg)$/i;
const HIDDEN_PROGRAM =
  /\.(?:mkv|mp4|avi|mov|webm|m4v|mp3|flac|m4a|epub|pdf|mobi|cbz|cbr|srt|jpe?g|png|docx?)\s*\.\w+$/i;
const RELEASE_TAGS =
  /\b(?:2160p|1080p|720p|480p|x26[45]|h[ ._]?26[45]|hevc|web[ ._-]?(?:dl|rip)|blu[ ._-]?ray|bdrip|hdtv|dvdrip|remux)\b/i;
const SHORT_EXTRA = /\b(?:sample|trailer|teaser|clip|featurette|extras?|deleted|short)\b/i;

const PAGE_SNIFF_BYTES = 256 * 1024;
const PROBE_TIMEOUT_MS = 60_000;
const MIN_MOVIE_SECONDS = 10 * 60;
const MAX_CHECKED_VIDEOS = 50;
// Damaged files can still hold a few late packets, and credits often have no video keyframes.
const MIN_PLAYABLE_SHARE = 0.8;

async function readStart(filePath: string, length: number): Promise<Buffer> {
  const file = await fs.open(filePath, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

function isWebPage(start: string): boolean {
  const body = start.replace(/^\uFEFF/, '').replace(/^(?:\s|<!--[\s\S]*?-->|<\?xml[^>]*\?>)+/, '');
  return /^<(?:!doctype\s+html|html|head|body|script|meta|title)\b/i.test(body);
}

/** Expired links and login walls often answer 200 with a page, which would be saved as the file. */
export async function assertRealFile(filePath: string): Promise<void> {
  const name = path.basename(filePath);
  const size = (await fs.stat(filePath).catch(() => null))?.size;
  if (size === undefined) return;
  if (size === 0) throw new Error('The site sent an empty file');
  if (PAGE_EXTENSIONS.test(name)) return;

  const start = (await readStart(filePath, PAGE_SNIFF_BYTES)).toString('utf8');
  if (isWebPage(start)) {
    const challenge = detectCaptchaOrAntiBot(start);
    throw new Error(
      challenge
        ? `The site sent a check instead of the file: ${challenge}`
        : 'The site sent a web page instead of the file',
    );
  }
  const expectsBinary = ['video', 'archive', 'audio'].includes(categorizeFilename(name));
  if (expectsBinary && size < MIB && /^\s*[{[]\s*(?:"|\{)/.test(start)) {
    throw new Error('The site sent an error message instead of the file');
  }
}

interface VideoFacts {
  durationSeconds: number;
  hasVideo: boolean;
}

async function runProbe(args: string[], signal: AbortSignal): Promise<string> {
  const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', ...args], {
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: 8 * MIB,
    signal,
  });
  return stdout;
}

async function readVideoFacts(filePath: string, signal: AbortSignal): Promise<VideoFacts> {
  const json = await runProbe(
    ['-show_entries', 'format=duration:stream=codec_type', '-of', 'json', '--', filePath],
    signal,
  );
  const data = JSON.parse(json) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string }>;
  };
  return {
    durationSeconds: Number.parseFloat(data.format?.duration ?? '') || 0,
    hasVideo: (data.streams ?? []).some((stream) => stream.codec_type === 'video'),
  };
}

/** The header states the full length even when the end is missing, so look for packets near it. */
async function findLastPacketTime(
  filePath: string,
  durationSeconds: number,
  signal: AbortSignal,
): Promise<number> {
  const from = Math.floor(durationSeconds * 0.95);
  const output = await runProbe(
    [
      '-select_streams', 'v:0',
      '-read_intervals', `${from}%+#50`,
      '-show_entries', 'packet=pts_time',
      '-of', 'csv=p=0',
      '--', filePath,
    ],
    signal,
  );
  return Math.max(0, ...output.split('\n').map((line) => Number.parseFloat(line) || 0));
}

function formatMinutes(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes} min` : `${Math.round(seconds)} s`;
}

async function checkVideo(filePath: string, signal: AbortSignal): Promise<void> {
  const name = path.basename(filePath);
  let facts: VideoFacts;
  try {
    facts = await readVideoFacts(filePath, signal);
  } catch (err) {
    if (signal.aborted) throw new Error('Cancelled');
    // Only a clean refusal by ffprobe says something about the file.
    if (typeof (err as { code?: unknown }).code !== 'number') return;
    throw new Error(`The video is damaged and cannot be opened: "${name}"`);
  }
  if (!facts.hasVideo) throw new Error(`The video is damaged and has no picture: "${name}"`);
  if (facts.durationSeconds <= 0) return;

  if (facts.durationSeconds > 60) {
    const last = await findLastPacketTime(filePath, facts.durationSeconds, signal).catch((err) => {
      if (signal.aborted) throw new Error('Cancelled');
      return typeof (err as { code?: unknown }).code === 'number' ? 0 : null;
    });
    if (last !== null && last < facts.durationSeconds * MIN_PLAYABLE_SHARE) {
      throw new Error(
        `The video is damaged and its end is missing (${formatMinutes(facts.durationSeconds)} expected): "${name}"`,
      );
    }
  }

  const isRelease = RELEASE_TAGS.test(name) && !SHORT_EXTRA.test(name.replaceAll('_', ' '));
  if (
    isRelease &&
    parseMediaName(name)?.kind === 'movie' &&
    facts.durationSeconds < MIN_MOVIE_SECONDS
  ) {
    throw new Error(
      `The video is far too short for a film, only ${formatMinutes(facts.durationSeconds)}: "${name}"`,
    );
  }
}

export async function assertPlayableVideos(dir: string, signal: AbortSignal): Promise<void> {
  const videos = (await listRemainingFiles(dir)).filter(
    (file) => categorizeFilename(file) === 'video' && !/\.iso$/i.test(file) && !SHORT_EXTRA.test(file),
  );
  for (const file of videos.slice(0, MAX_CHECKED_VIDEOS)) {
    await checkVideo(path.join(dir, file), signal);
  }
}

/**
 * Programs that have no business here: disguised as another file type, or packed with a film,
 * music or a book. Software downloads are left alone.
 */
export async function findRiskyFiles(
  dir: string,
  opts: { names?: string[]; expectsMedia?: boolean } = {},
): Promise<string[]> {
  const files = await listRemainingFiles(dir);
  const programs = files.filter((file) => PROGRAMS.test(file));
  if (programs.length === 0) return [];

  let mediaBytes = 0;
  let totalBytes = 0;
  for (const file of files) {
    const { size } = await fs.lstat(path.join(dir, file));
    totalBytes += size;
    if (['video', 'audio', 'book'].includes(categorizeFilename(file))) mediaBytes += size;
  }
  const claimsMedia = [...(opts.names ?? []), ...programs].some(
    (name) => RELEASE_TAGS.test(name) || /\bS\d{1,2}[ ._-]?E\d{1,3}\b/i.test(name),
  );
  if (opts.expectsMedia || claimsMedia || mediaBytes > totalBytes / 2) return programs;
  return programs.filter((file) => HIDDEN_PROGRAM.test(file));
}
