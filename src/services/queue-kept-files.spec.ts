import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type QueueHarness, createQueueHarness, waitFor } from '../testing/harness';

const ARCHIVE = 'https://93.184.216.34/film.7z';
const VIDEO = 'https://93.184.216.34/film.mkv';

let harness: QueueHarness;
beforeEach(async () => {
  harness = await createQueueHarness();
});
afterEach(() => harness.close());

const downloads = async () => (await harness.log('aria2c')).trim().split('\n').filter(Boolean).length;
const inDrive = () => fs.readdir(path.join(harness.stubDir, 'drive')).catch(() => [] as string[]);
const stub = (name: string, body = '') => fs.writeFile(path.join(harness.stubDir, name), body);

describe('a step after the download fails', () => {
  it('keeps the archive, and extracts it once the password is right', async () => {
    const [{ id }] = await harness.enqueue({ urls: [ARCHIVE], autoExtract: true });
    const failed = await harness.waitForStatus(id, 'failed');
    expect(failed.errorInfo?.code).toBe('archive-password');
    expect(Date.parse(failed.keptUntil!)).toBeGreaterThan(Date.now() + 23 * 60 * 60_000);

    await harness.queue.retryJob(id, { archivePassword: 'secret' });
    const done = await harness.waitForStatus(id, 'completed');
    expect(await downloads()).toBe(1);
    expect(await inDrive()).toEqual(['film.mkv']);
    expect(done.keptUntil).toBeUndefined();
    expect(JSON.stringify(done)).not.toContain('secret');
    expect(await fs.readdir(harness.config.stagingDir)).toEqual([]);
  });

  it('can upload the archive as it is, even after a restart lost the password', async () => {
    const [{ id }] = await harness.enqueue({
      urls: [ARCHIVE],
      autoExtract: true,
      archivePassword: 'wrong',
    });
    await harness.waitForStatus(id, 'failed');
    await harness.queue.shutdown();
    await harness.restart();

    await expect(harness.queue.retryJob(id)).rejects.toThrow(/never saved/);
    await harness.queue.retryJob(id, { keepArchive: true });
    await harness.waitForStatus(id, 'completed');
    expect(await downloads()).toBe(1);
    expect(await inDrive()).toEqual(['film.7z']);
  });

  it('downloads again when asked', async () => {
    const [{ id }] = await harness.enqueue({ urls: [ARCHIVE], autoExtract: true });
    await harness.waitForStatus(id, 'failed');
    await harness.queue.retryJob(id, { downloadAgain: true, archivePassword: 'secret' });
    await harness.waitForStatus(id, 'completed');
    expect(await downloads()).toBe(2);
  });

  it('keeps the files when a new download is impossible because the login is gone', async () => {
    const [{ id }] = await harness.enqueue({
      urls: [ARCHIVE],
      autoExtract: true,
      headers: [{ name: 'Cookie', value: 'session=1' }],
    });
    await harness.waitForStatus(id, 'failed');
    await harness.queue.shutdown();
    await harness.restart();

    await expect(harness.queue.retryJob(id, { downloadAgain: true })).rejects.toThrow(/never saved/);
    await harness.queue.retryJob(id, { archivePassword: 'secret' });
    await harness.waitForStatus(id, 'completed');
    expect(await downloads()).toBe(1);
  });

  it('deletes the files after a day, or when another transfer needs the room', async () => {
    const [first, second] = await harness.enqueue({
      urls: [ARCHIVE, 'https://93.184.216.34/other.7z'],
      autoExtract: true,
    });
    await harness.waitForStatus(first.id, 'failed');
    await harness.waitForStatus(second.id, 'failed');

    await harness.queue.freeDiskSpace(Number.MAX_SAFE_INTEGER);
    expect(harness.queue.getJob(first.id)!.keptUntil).toBeUndefined();
    expect(await fs.readdir(harness.config.stagingDir)).toEqual([]);

    await harness.queue.retryJob(first.id);
    await harness.waitForStatus(first.id, 'failed');
    await harness.queue.expireKeptFiles(Date.now() + 23 * 60 * 60_000);
    expect(harness.queue.getJob(first.id)!.keptUntil).toBeDefined();
    await harness.queue.expireKeptFiles(Date.now() + 25 * 60 * 60_000);
    expect(harness.queue.getJob(first.id)!.keptUntil).toBeUndefined();
    expect(await downloads()).toBe(3);
  });

  it('removes the files when the job is removed', async () => {
    const [{ id }] = await harness.enqueue({ urls: [ARCHIVE], autoExtract: true });
    await harness.waitForStatus(id, 'failed');
    await harness.queue.deleteJob(id);
    expect(await fs.readdir(harness.config.stagingDir)).toEqual([]);
  });
});

describe('a download that is not the file', () => {
  it('stops a web page, and fetches the link again on a retry', async () => {
    await stub('aria2c.body', '\n<!DOCTYPE html><html><body>Link expired</body></html>');
    const [{ id }] = await harness.enqueue({ urls: [VIDEO] });
    const failed = await harness.waitForStatus(id, 'failed');
    expect(failed.errorInfo?.code).toBe('web-page');
    expect(await inDrive()).toEqual([]);

    await fs.rm(path.join(harness.stubDir, 'aria2c.body'));
    await harness.queue.retryJob(id);
    await harness.waitForStatus(id, 'completed');
    expect(await downloads()).toBe(2);
  });

  it('names a captcha page as one', async () => {
    await stub('aria2c.body', '<html><div class="cf-turnstile"></div></html>');
    const [{ id }] = await harness.enqueue({ urls: [VIDEO] });
    expect((await harness.waitForStatus(id, 'failed')).errorInfo?.code).toBe('human-check');
  });

  it('stops a damaged video, and uploads it when the user insists', async () => {
    await stub('ffprobe.fail');
    const [{ id }] = await harness.enqueue({ urls: [VIDEO] });
    expect((await harness.waitForStatus(id, 'failed')).errorInfo?.code).toBe('broken-video');

    await harness.queue.retryJob(id, { acceptWarnings: true });
    await harness.waitForStatus(id, 'completed');
    expect(await downloads()).toBe(1);
    expect(await inDrive()).toEqual(['film.mkv']);
  });

  it('asks about a disguised program, and can leave it out', async () => {
    const [{ id }] = await harness.enqueue({ urls: ['https://93.184.216.34/film.mkv.exe'] });
    const failed = await harness.waitForStatus(id, 'failed');
    expect(failed.errorInfo?.code).toBe('risky-files');
    expect(failed.error).toContain('film.mkv.exe');

    await harness.queue.retryJob(id, { removePrograms: true });
    await waitFor(() => harness.queue.getJob(id)?.error?.includes('Nothing was left'));
    await harness.queue.retryJob(id, { downloadAgain: true });
    expect(await inDrive()).toEqual([]);
  });
});
