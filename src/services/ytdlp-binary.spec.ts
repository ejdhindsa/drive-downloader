import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configureYtDlpBinary, getYtDlpBinary, updateYtDlp } from './ytdlp-binary';

const lookupFn = async () => [{ address: '93.184.216.34' }];
const script = (version: string) => `#!/bin/sh\necho ${version}\n`;

let dir: string;
let previousPath: string | undefined;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-ytdlp-bin-'));
  await fs.mkdir(path.join(dir, 'image'));
  await fs.writeFile(path.join(dir, 'image', 'yt-dlp'), script('2026.01.01'), { mode: 0o755 });
  previousPath = process.env.PATH;
  process.env.PATH = `${path.join(dir, 'image')}${path.delimiter}/usr/bin${path.delimiter}/bin`;
  configureYtDlpBinary(path.join(dir, 'data'));
});

afterEach(async () => {
  process.env.PATH = previousPath;
  await fs.rm(dir, { recursive: true, force: true });
});

function release(version: string, body: string, sum?: string): typeof fetch {
  const digest = sum ?? crypto.createHash('sha256').update(body).digest('hex');
  return (async (url: string) => {
    if (url.endsWith('/latest')) return new Response(JSON.stringify({ tag_name: version }));
    if (url.endsWith('/SHA2-256SUMS')) {
      return new Response(`${'0'.repeat(64)}  yt-dlp.exe\n${digest}  yt-dlp\n`);
    }
    return new Response(body);
  }) as typeof fetch;
}

describe('yt-dlp updates', () => {
  it('installs a newer release and prefers it over the image copy', async () => {
    expect(await getYtDlpBinary()).toMatchObject({ version: '2026.01.01', source: 'image' });
    const fetchFn = release('2026.02.02', script('2026.02.02'));
    expect(await updateYtDlp({ fetchFn, lookupFn })).toMatchObject({
      version: '2026.02.02',
      source: 'updated',
    });
  });

  it('returns to the image copy once a rebuilt image is newer', async () => {
    await updateYtDlp({ fetchFn: release('2026.02.02', script('2026.02.02')), lookupFn });
    await fs.writeFile(path.join(dir, 'image', 'yt-dlp'), script('2026.03.03'));
    configureYtDlpBinary(path.join(dir, 'data'));
    expect(await getYtDlpBinary()).toMatchObject({ version: '2026.03.03', source: 'image' });
  });

  it.each([
    ['a wrong checksum', script('2026.02.02'), 'f'.repeat(64), /failed its checksum/],
    ['a copy that does not run', '#!/bin/sh\nexit 1\n', undefined, /does not run on this server/],
  ])('keeps the current version after %s', async (_label, body, sum, message) => {
    const fetchFn = release('2026.02.02', body, sum);
    await expect(updateYtDlp({ fetchFn, lookupFn })).rejects.toThrow(message);
    expect(await getYtDlpBinary()).toMatchObject({ version: '2026.01.01', source: 'image' });
  });
});
