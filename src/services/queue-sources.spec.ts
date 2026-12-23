import { afterEach, describe, expect, it } from 'vitest';
import type { UrlResolver } from '../resolvers/types';
import { type QueueHarness, createQueueHarness, waitFor } from '../testing/harness';

const FOLDER = 'https://93.184.216.34/folder/abc';
const FILE_A = 'https://93.184.216.35/files/a.bin';
const FILE_B = 'https://93.184.216.35/files/b.bin';

const folderResolver: UrlResolver = {
  id: 'folder',
  label: 'Folder Host',
  canHandle: (url) => url.pathname.startsWith('/folder/'),
  resolve: async () => ({
    items: [FILE_A, FILE_B].map((downloadUrl) => ({
      downloadUrl,
      filename: downloadUrl.split('/').pop(),
      hoster: 'Folder Host',
      headers: [{ name: 'Cookie', value: 'accountToken=guest' }],
    })),
  }),
};

let harness: QueueHarness;
afterEach(() => harness.close());

describe('files picked from a hoster folder', () => {
  it('renews the hoster session cookie for a picked file', async () => {
    harness = await createQueueHarness({ resolvers: [folderResolver] });
    const [job] = await harness.enqueue({
      urls: [FILE_B],
      sources: { [FILE_B]: { url: FOLDER, name: 'b.bin' } },
    });

    await harness.waitForStatus(job.id, 'completed');
    const log = await harness.log('aria2c');
    expect(log).toContain('--header=Cookie: accountToken=guest');
    expect(log).toContain(FILE_B);
    expect(log).not.toContain(FILE_A);
  });

  it('expands a folder link into one transfer per file, in order', async () => {
    harness = await createQueueHarness({ resolvers: [folderResolver] });
    const [job] = await harness.enqueue({ urls: [FOLDER], customFilename: 'ignored.bin' });

    await harness.waitForStatus(job.id, 'completed');
    await waitFor(() => harness.queue.listJobs().every((j) => j.status === 'completed'));

    const jobs = harness.queue.listJobs().reverse();
    expect(jobs.map((j) => j.resolvedFilename)).toEqual(['a.bin', 'b.bin']);
    expect(jobs[0].id).toBe(job.id);
    const log = await harness.log('aria2c');
    expect(log.trim().split('\n')).toHaveLength(2);
    expect(log.indexOf(FILE_A)).toBeLessThan(log.indexOf(FILE_B));
  });

  it('keeps archive parts from a folder together as one transfer', async () => {
    const parts = ['x.part2.rar', 'x.part1.rar', 'notes.txt'];
    harness = await createQueueHarness({
      resolvers: [
        {
          ...folderResolver,
          resolve: async () => ({
            items: parts.map((filename, i) => ({
              downloadUrl: `https://93.184.216.35/dl/${i}`,
              filename,
              hoster: 'Folder Host',
            })),
          }),
        },
      ],
    });
    await harness.enqueue({ urls: [FOLDER], autoExtract: true });
    await waitFor(() => harness.queue.listJobs().length === 2);

    const archive = harness.queue.listJobs().find((j) => j.partUrls);
    expect(archive?.partUrls).toEqual([
      'https://93.184.216.35/dl/1',
      'https://93.184.216.35/dl/0',
    ]);
  });

  it('fails clearly when the picked file has left the folder', async () => {
    harness = await createQueueHarness({ resolvers: [folderResolver] });
    const gone = 'https://93.184.216.35/files/gone.bin';
    const [job] = await harness.enqueue({
      urls: [gone],
      sources: { [gone]: { url: FOLDER, name: 'gone.bin' } },
    });

    const failed = await harness.waitForStatus(job.id, 'failed');
    expect(failed.error).toContain('"gone.bin" is no longer available');
  });
});
