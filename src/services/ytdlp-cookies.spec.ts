import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  configureYtDlpCookies,
  deleteYtDlpCookies,
  hasYtDlpCookies,
  saveYtDlpCookies,
  withYtDlpCookies,
} from './ytdlp-cookies';

const COOKIES = '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsecret\n';

let dataDir: string;
beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-cookie-spec-'));
  configureYtDlpCookies(dataDir, undefined);
});
afterEach(() => fs.rm(dataDir, { recursive: true, force: true }));

describe('yt-dlp cookies', () => {
  it('stores an uploaded file privately and hands each run a disposable copy', async () => {
    await saveYtDlpCookies(COOKIES);
    const stored = path.join(dataDir, 'ytdlp-cookies.txt');
    expect((await fs.stat(stored)).mode & 0o777).toBe(0o600);

    const copy = await withYtDlpCookies(async (cookiesPath) => {
      expect(await fs.readFile(cookiesPath!, 'utf8')).toBe(COOKIES);
      await fs.writeFile(cookiesPath!, 'rewritten by yt-dlp');
      return cookiesPath!;
    });
    await expect(fs.access(copy)).rejects.toThrow();
    expect(await fs.readFile(stored, 'utf8')).toBe(COOKIES);
  });

  it('rejects text that is not a cookies.txt export', async () => {
    await expect(saveYtDlpCookies('SID=secret; other=1')).rejects.toThrow(/Netscape format/);
    expect(await hasYtDlpCookies()).toBe(false);
  });

  it('falls back to YTDLP_COOKIES_FILE after the upload is deleted', async () => {
    const envFile = path.join(dataDir, 'mounted.txt');
    await fs.writeFile(envFile, 'mounted');
    configureYtDlpCookies(dataDir, envFile);
    await saveYtDlpCookies(COOKIES);
    await deleteYtDlpCookies();
    expect(await withYtDlpCookies(async (p) => fs.readFile(p!, 'utf8'))).toBe('mounted');
  });
});
