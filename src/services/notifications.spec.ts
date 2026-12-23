import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config';
import { type QueueHarness, createQueueHarness, makeConfig, waitFor } from '../testing/harness';
import {
  type JobNotification,
  NotificationBatcher,
  dispatchNotifications,
  hasConfiguredNotificationChannel,
} from './notifications';

const lookupFn = async () => [{ address: '93.184.216.34' }];
const DISCORD = 'https://discord.com/api/webhooks/123/secret-hook';
const ALL_CHANNELS: Partial<AppConfig> = {
  discordWebhookUrl: DISCORD,
  ntfyUrl: 'https://ntfy.sh/my-private-topic',
  telegramBotToken: '12345:bot-secret',
  telegramChatId: '99999',
};

function event(name: string, error?: string): JobNotification {
  return {
    kind: error ? 'failed' : 'completed',
    job: { id: name, resolvedFilename: name, destinationRemote: 'gdrive:Media/Movies', error },
  };
}

function recorder(status = 200) {
  const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({
      url,
      headers: init.headers as Record<string, string>,
      body: String(init.body),
    });
    return new Response(null, { status });
  }) as typeof fetch;
  return { seen, fetchFn };
}

describe('dispatchNotifications', () => {
  it('sends one failed transfer to every channel', async () => {
    const config = makeConfig('/tmp/x', ALL_CHANNELS);
    expect(hasConfiguredNotificationChannel(config)).toBe(true);
    const { seen, fetchFn } = recorder();
    const result = await dispatchNotifications(config, [event('Ep.mkv', 'HTTP 503')], {
      fetchFn,
      lookupFn,
    });

    expect(result).toEqual({ sent: ['discord', 'ntfy', 'telegram'], errors: [] });
    expect(JSON.parse(seen[0].body).embeds[0]).toMatchObject({
      title: 'Transfer Failed',
      description: 'Ep.mkv failed: HTTP 503',
      color: 0xef4444,
    });
    expect(seen[1].headers).toMatchObject({ Title: 'Transfer Failed', Priority: 'high' });
    expect(JSON.parse(seen[2].body).text).toBe('Transfer Failed\nEp.mkv failed: HTTP 503');
  });

  it('puts many transfers in one message, failures first', async () => {
    const { seen, fetchFn } = recorder();
    const events = Array.from({ length: 14 }, (_, i) => event(`file-${i}`));
    events.push(event('broken.zip', 'HTTP 404'));
    const config = makeConfig('/tmp/x', { discordWebhookUrl: DISCORD });
    await dispatchNotifications(config, events, { fetchFn, lookupFn });

    const [embed] = JSON.parse(seen[0].body).embeds;
    expect(embed.title).toBe('Transfers: 14 finished, 1 failed');
    const lines = embed.description.split('\n');
    expect(lines[0]).toBe('✗ broken.zip: HTTP 404');
    expect(lines).toHaveLength(11);
    expect(lines[10]).toBe('and 5 more');
  });

  it('reports a refused webhook without revealing its address', async () => {
    const { fetchFn } = recorder(404);
    const config = makeConfig('/tmp/x', { discordWebhookUrl: DISCORD });
    const result = await dispatchNotifications(config, [event('a')], { fetchFn, lookupFn });
    expect(result).toEqual({ sent: [], errors: ['discord: HTTP 404'] });

    const broken = (async (url: string) => {
      throw new Error(`cannot reach ${url}`);
    }) as typeof fetch;
    const { errors } = await dispatchNotifications(config, [event('a')], {
      fetchFn: broken,
      lookupFn,
    });
    expect(errors).toEqual(['discord: cannot reach [REDACTED]']);
  });

  it('refuses webhooks on private addresses', async () => {
    const config = makeConfig('/tmp/x', { discordWebhookUrl: 'http://127.0.0.1:8080/hook' });
    const { errors } = await dispatchNotifications(config, [event('a')], { lookupFn });
    expect(errors[0]).toMatch(/Blocked private or reserved IP/);
  });
});

describe('NotificationBatcher', () => {
  afterEach(() => vi.useRealTimers());

  it('waits for a quiet moment, but never longer than the limit', async () => {
    vi.useFakeTimers();
    const batches: number[] = [];
    const batcher = new NotificationBatcher(
      async (events) => {
        batches.push(events.length);
        return { sent: [], errors: [] };
      },
      1000,
      2500,
    );

    batcher.add(event('single'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(batches).toEqual([1]);

    for (let i = 0; i < 6; i += 1) {
      batcher.add(event(`steady-${i}`));
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(batches[1]).toBeGreaterThanOrEqual(5);
  });
});

describe('alerts for quick transfers', () => {
  let harness: QueueHarness;
  afterEach(() => harness.close());

  it('reports a download that finishes seconds after it was queued', async () => {
    harness = await createQueueHarness();
    const reported: string[] = [];
    (harness.queue as unknown as { notifications: NotificationBatcher }).notifications =
      new NotificationBatcher(async (events) => {
        reported.push(...events.map((e) => `${e.kind} ${e.job.resolvedFilename}`));
        return { sent: [], errors: [] };
      }, 1);

    await harness.enqueue({ urls: ['https://93.184.216.34/quick.bin'] });
    await waitFor(() => reported.length === 1);
    expect(reported).toEqual(['completed quick.bin']);
  });

  it('sends what is still waiting before the server stops', async () => {
    harness = await createQueueHarness();
    let sent = 0;
    (harness.queue as unknown as { notifications: NotificationBatcher }).notifications =
      new NotificationBatcher(async (events) => {
        sent += events.length;
        return { sent: [], errors: [] };
      }, 60_000);
    const [job] = await harness.enqueue({ urls: ['https://93.184.216.34/quick.bin'] });
    await harness.waitForStatus(job.id, 'completed');
    await harness.queue.shutdown();
    expect(sent).toBe(1);
  });
});
