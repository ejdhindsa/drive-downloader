import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { MIB } from '../consts';
import { type SafeFetchOptions, readBoundedBytes, readBoundedText, safeFetch } from '../utils/security';
import { resolveBinary } from './extractor';

const execFileAsync = promisify(execFile);
const LATEST_RELEASE_URL = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const RELEASE_BASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/download';
const MAX_BINARY_BYTES = 50 * MIB;
const VERSION_PATTERN = /^\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/;
// The version is part of the name because a running yt-dlp keeps reading its own file.
const MANAGED_NAME = /^yt-dlp-(\d{4}\.\d{2}\.\d{2}(?:\.\d+)?)$/;

export interface YtDlpBinary {
  path: string;
  version: string;
  source: 'updated' | 'image';
}

type FetchOptions = Pick<SafeFetchOptions, 'proxyUrl' | 'fetchFn' | 'lookupFn'>;

let managedDir: string | undefined;
let current: Promise<YtDlpBinary | null> | undefined;

export function configureYtDlpBinary(dataDir: string): void {
  managedDir = path.join(dataDir, 'bin');
  current = undefined;
}

function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function readVersion(binaryPath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(binaryPath, ['--no-config', '--version'], {
      timeout: 20_000,
    });
    const version = stdout.trim();
    return VERSION_PATTERN.test(version) ? version : null;
  } catch {
    return null;
  }
}

async function listManagedVersions(): Promise<string[]> {
  if (!managedDir) return [];
  const names = await fs.readdir(managedDir).catch(() => [] as string[]);
  return names
    .flatMap((name) => MANAGED_NAME.exec(name)?.[1] ?? [])
    .sort((a, b) => compareVersions(b, a));
}

async function pickNewest(): Promise<YtDlpBinary | null> {
  const imagePath = await resolveBinary(['yt-dlp']).catch(() => null);
  const imageVersion = imagePath ? await readVersion(imagePath) : null;

  for (const version of await listManagedVersions()) {
    if (imageVersion && compareVersions(version, imageVersion) <= 0) break;
    const candidate = path.join(managedDir!, `yt-dlp-${version}`);
    if ((await readVersion(candidate)) === version) {
      return { path: candidate, version, source: 'updated' };
    }
  }
  return imagePath
    ? { path: imagePath, version: imageVersion ?? 'unknown', source: 'image' }
    : null;
}

/** The newest working copy: one installed by an update, or the one built into the image. */
export function getYtDlpBinary(): Promise<YtDlpBinary | null> {
  current ??= pickNewest();
  return current;
}

async function fetchReleaseFile(url: string, opts: FetchOptions): Promise<Response> {
  const { response } = await safeFetch(url, {
    ...opts,
    headers: { 'User-Agent': 'drive-downloader/1.0' },
    timeoutMs: 60_000,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`GitHub returned HTTP ${response.status} for the yt-dlp update`);
  }
  return response;
}

async function installLatest(opts: FetchOptions): Promise<YtDlpBinary | null> {
  if (!managedDir) throw new Error('yt-dlp updates are not configured');
  const release = JSON.parse(await readBoundedText(await fetchReleaseFile(LATEST_RELEASE_URL, opts))) as {
    tag_name?: string;
  };
  const version = release.tag_name ?? '';
  if (!VERSION_PATTERN.test(version)) throw new Error('GitHub returned an unexpected yt-dlp version');

  const installed = await getYtDlpBinary();
  if (installed && installed.version !== 'unknown' && compareVersions(installed.version, version) >= 0) {
    return installed;
  }

  const releaseUrl = `${RELEASE_BASE_URL}/${version}`;
  const sums = await readBoundedText(await fetchReleaseFile(`${releaseUrl}/SHA2-256SUMS`, opts));
  const expected = /^([0-9a-f]{64})\s+\*?yt-dlp$/m.exec(sums)?.[1];
  if (!expected) throw new Error('The yt-dlp release has no checksum to verify');
  const binary = await readBoundedBytes(
    await fetchReleaseFile(`${releaseUrl}/yt-dlp`, opts),
    MAX_BINARY_BYTES,
  );
  const actual = crypto.createHash('sha256').update(binary).digest('hex');
  if (actual !== expected) throw new Error('The yt-dlp download failed its checksum');

  await fs.mkdir(managedDir, { recursive: true });
  const target = path.join(managedDir, `yt-dlp-${version}`);
  const temporary = `${target}.tmp`;
  await fs.writeFile(temporary, binary, { mode: 0o755 });
  await fs.chmod(temporary, 0o755);
  if ((await readVersion(temporary)) !== version) {
    await fs.rm(temporary, { force: true });
    throw new Error('The new yt-dlp does not run on this server; keeping the current version');
  }
  await fs.rename(temporary, target);

  // Keep the previous copy: a transfer that is running now may still be using it.
  for (const old of (await listManagedVersions()).slice(2)) {
    await fs.rm(path.join(managedDir, `yt-dlp-${old}`), { force: true });
  }
  current = undefined;
  return getYtDlpBinary();
}

let updating: Promise<YtDlpBinary | null> | undefined;

export function updateYtDlp(opts: FetchOptions = {}): Promise<YtDlpBinary | null> {
  updating ??= installLatest(opts).finally(() => {
    updating = undefined;
  });
  return updating;
}
