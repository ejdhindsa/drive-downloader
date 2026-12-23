import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type QueueHarness, createQueueHarness, waitFor } from '../testing/harness';

const URL_A = 'https://93.184.216.34/a.bin';

let harness: QueueHarness;
afterEach(() => harness.close());

describe('the step a job stopped at', () => {
  it('records a download failure and an upload failure separately', async () => {
    harness = await createQueueHarness();
    const downloadFail = path.join(harness.stubDir, 'aria2c.fail');
    await fs.writeFile(downloadFail, '[ERROR] status=404\n');
    const [first] = await harness.enqueue({ urls: [URL_A] });
    expect((await harness.waitForStatus(first.id, 'failed')).stoppedAt).toBe('downloading');

    await fs.rm(downloadFail);
    await fs.writeFile(path.join(harness.stubDir, 'rclone.fail'), 'storageQuotaExceeded\n');
    await harness.queue.retryJob(first.id);
    await waitFor(() => {
      const job = harness.queue.getJob(first.id);
      return job?.status === 'failed' && job.stoppedAt === 'uploading';
    });
    expect(harness.queue.getJob(first.id)?.errorInfo?.code).toBe('drive-full');
  });
});
