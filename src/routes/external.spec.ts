import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../server';
import { type QueueHarness, createQueueHarness } from '../testing/harness';

const URL_A = 'https://93.184.216.34/a.bin';

let harness: QueueHarness;
let app: FastifyInstance;
let token: string;

beforeEach(async () => {
  harness = await createQueueHarness();
  ({ app } = await buildApp({ config: harness.config, queue: harness.queue, logger: false }));
  const created = await app.inject({
    method: 'POST',
    url: '/api/tokens',
    payload: { name: 'laptop' },
  });
  token = created.json().token;
});
afterEach(async () => {
  await app.close();
  await harness.close();
});

const call = (method: 'GET' | 'POST', url: string, payload?: object, auth = `Bearer ${token}`) =>
  app.inject({
    method,
    url,
    payload,
    // What a browser extension sends: a foreign origin with no cookies.
    headers: { authorization: auth, origin: 'chrome-extension://abc', 'sec-fetch-site': 'none' },
  });

describe('API tokens', () => {
  it('shows a token once and never lists or stores it', async () => {
    expect(token).toMatch(/^dd_/);
    const listed = await app.inject({ method: 'GET', url: '/api/tokens' });
    expect(listed.json().tokens).toMatchObject([{ name: 'laptop', hint: token.slice(-4) }]);
    expect(listed.body).not.toContain(token);
  });

  it.each([
    ['no token', ''],
    ['a wrong token', `Bearer dd_${'x'.repeat(43)}`],
    ['basic auth', 'Basic YWRtaW46YWRtaW4='],
  ])('rejects %s', async (_label, auth) => {
    expect((await call('GET', '/api/ext/jobs', undefined, auth)).statusCode).toBe(401);
    expect((await call('POST', '/api/ext/jobs', { urls: [URL_A] }, auth)).statusCode).toBe(401);
    expect(harness.queue.listJobs()).toEqual([]);
  });

  it('stops working once revoked', async () => {
    expect((await call('GET', '/api/ext/jobs')).statusCode).toBe(200);
    const { tokens } = (await app.inject({ method: 'GET', url: '/api/tokens' })).json();
    await app.inject({ method: 'DELETE', url: `/api/tokens/${tokens[0].id}` });
    expect((await call('GET', '/api/ext/jobs')).statusCode).toBe(401);
  });

  it('gives no access outside /api/ext', async () => {
    const res = await call('POST', '/api/jobs', { urls: [URL_A], folder: 'Movies' });
    expect(res.statusCode).toBe(403);
  });
});

describe('queueing from outside', () => {
  it('queues with a preset by name, letting the request override it', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/presets',
      payload: { name: 'Films', path: 'Movies/4K', options: { conflictPolicy: 'rename' } },
    });
    const res = await call('POST', '/api/ext/jobs', { urls: [URL_A], preset: 'films' });
    expect(res.statusCode).toBe(201);
    expect(res.json().jobs[0]).toMatchObject({
      destinationRemote: 'gdrive:Media/Movies/4K',
      conflictPolicy: 'rename',
    });

    const other = await call('POST', '/api/ext/jobs', {
      urls: ['https://93.184.216.34/b.bin'],
      preset: 'films',
      path: 'Books',
    });
    expect(other.json().jobs[0].destinationRemote).toBe('gdrive:Media/Books');
  });

  it('explains a missing destination, an unknown preset and duplicates', async () => {
    const bare = await call('POST', '/api/ext/jobs', { urls: [URL_A] });
    expect(bare.json().error).toMatch(/preset or a destination/);
    const unknown = await call('POST', '/api/ext/jobs', { urls: [URL_A], preset: 'nope' });
    expect(unknown.json().error).toMatch(/no preset called "nope"/);

    await call('POST', '/api/ext/jobs', { urls: [URL_A], path: 'Movies' });
    const again = await call('POST', '/api/ext/jobs', { urls: [URL_A], path: 'Movies' });
    expect(again.statusCode).toBe(409);
    expect(again.json().duplicates).toHaveLength(1);
  });

  it('controls jobs', async () => {
    const res = await call('POST', '/api/ext/jobs', {
      urls: [URL_A],
      path: 'Movies',
      startAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const { id } = res.json().jobs[0];
    expect((await call('POST', `/api/ext/jobs/${id}/pause`)).json().job.status).toBe('paused');
    expect((await call('POST', `/api/ext/jobs/${id}/cancel`)).json().job.status).toBe('cancelled');
    expect((await call('POST', '/api/ext/jobs/none/cancel')).statusCode).toBe(404);
  });
});

describe('the iPhone share sheet', () => {
  it('finds the links in shared text and answers with a sentence', async () => {
    const res = await call('POST', '/api/ext/share', {
      text: `Look at this! ${URL_A}, or https://93.184.216.34/b.bin.`,
      path: 'Movies/4K',
    });
    expect([res.statusCode, res.body]).toEqual([201, 'Sent 2 links to Movies/4K.']);

    const again = await call('POST', '/api/ext/share', { text: URL_A, path: 'Movies' });
    expect(again.statusCode).toBe(409);
    expect(again.body).toMatch(/^Not sent: "a.bin" is already/);
    expect((await call('POST', '/api/ext/share', { text: 'hello' })).body).toMatch(/no link/);
    expect((await call('POST', '/api/ext/share', { text: URL_A }, 'x')).statusCode).toBe(401);
  });
});
