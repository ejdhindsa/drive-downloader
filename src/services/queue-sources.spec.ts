import { afterEach, describe, expect, it } from 'vitest';
import type { UrlResolver } from '../resolvers/types';
import { type QueueHarness, createQueueHarness } from '../testing/harness';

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
