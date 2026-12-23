import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const COOKIES_FILENAME = 'ytdlp-cookies.txt';
const MAX_COOKIES_BYTES = 512 * 1024;

let configuredPath: string | undefined;
let uploadedPath: string | undefined;

/** An uploaded file wins over YTDLP_COOKIES_FILE. */
export function configureYtDlpCookies(dataDir: string, envPath: string | undefined): void {
  uploadedPath = path.join(dataDir, COOKIES_FILENAME);
  configuredPath = envPath?.trim() || undefined;
}

async function findCookiesFile(): Promise<string | undefined> {
  for (const candidate of [uploadedPath, configuredPath]) {
    if (!candidate) continue;
    const found = await fs.access(candidate).then(
      () => true,
      () => false,
    );
    if (found) return candidate;
  }
  return undefined;
}

export async function hasYtDlpCookies(): Promise<boolean> {
  return (await findCookiesFile()) !== undefined;
}

export async function saveYtDlpCookies(text: string): Promise<void> {
  if (!uploadedPath) throw new Error('Cookie storage is not configured');
  if (Buffer.byteLength(text) > MAX_COOKIES_BYTES) {
    throw new Error('The cookies file is larger than 512 KB');
  }
  const isNetscapeFormat = text
    .split(/\r?\n/)
    .some((line) => line.replace(/^#HttpOnly_/, '').split('\t').length === 7);
  if (!isNetscapeFormat) {
    throw new Error('That is not a cookies.txt file. Export cookies in Netscape format.');
  }
  await fs.writeFile(uploadedPath, text, { mode: 0o600 });
  await fs.chmod(uploadedPath, 0o600);
}

export async function deleteYtDlpCookies(): Promise<void> {
  if (uploadedPath) await fs.rm(uploadedPath, { force: true });
}

/** yt-dlp rewrites its cookies file on exit, so each run gets a private copy. */
export async function withYtDlpCookies<T>(
  run: (cookiesPath: string | undefined) => Promise<T>,
): Promise<T> {
  const source = await findCookiesFile();
  if (!source) return run(undefined);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-cookies-'));
  try {
    const copy = path.join(dir, 'cookies.txt');
    await fs.writeFile(copy, await fs.readFile(source), { mode: 0o600 });
    return await run(copy);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
