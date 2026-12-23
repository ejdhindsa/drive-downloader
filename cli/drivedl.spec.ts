import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../src/server';
import { type QueueHarness, createQueueHarness } from '../src/testing/harness';

let harness: QueueHarness;
let app: FastifyInstance;
let env: NodeJS.ProcessEnv;

beforeAll(async () => {
  harness = await createQueueHarness();
  ({ app } = await buildApp({ config: harness.config, queue: harness.queue, logger: false }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { token } = (
    await app.inject({ method: 'POST', url: '/api/tokens', payload: { name: 'cli' } })
  ).json();
  env = {
    ...process.env,
    XDG_CONFIG_HOME: path.join(harness.tmpDir, 'xdg'),
    DRIVEDL_URL: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`,
    DRIVEDL_TOKEN: token,
  };
});
afterAll(async () => {
  await app.close();
  await harness.close();
});

function run(args: string[], input = '', extraEnv: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'drivedl.mjs'), ...args], {
      env: { ...env, ...extraEnv },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}

it('queues links from arguments and stdin, follows them and lists the queue', async () => {
  const added = await run(
    ['add', 'https://93.184.216.34/a.bin', '-', '--to', 'Movies/4K', '--watch'],
    'https://93.184.216.34/b.bin\n',
  );
  expect(added.err).toBe('');
  expect(added.code).toBe(0);
  expect(added.out).toMatch(/completed\s+a\.bin/);
  expect(added.out).toMatch(/completed\s+b\.bin/);
  expect(harness.queue.listJobs()[0].destinationRemote).toBe('gdrive:Media/Movies/4K');
  expect((await run(['list'])).out.trim().split('\n')).toHaveLength(2);
});

it('explains duplicates, bad tokens and unknown commands with a failing exit code', async () => {
  const url = 'https://93.184.216.34/dup.bin';
  await run(['add', url, '--to', 'Movies', '--watch']);
  const duplicate = await run(['add', url, '--to', 'Movies']);
  expect(duplicate).toMatchObject({ code: 1 });
  expect(duplicate.err).toContain('Use --force');
  expect((await run(['add', url, '--to', 'Movies', '--force'])).code).toBe(0);

  expect((await run(['list'], '', { DRIVEDL_TOKEN: 'nope' })).err).toContain('revoked API token');
  expect((await run(['frobnicate'])).err).toContain('Unknown command');
});

it('saves the login privately', async () => {
  const input = `${env.DRIVEDL_URL}\n${env.DRIVEDL_TOKEN}\n`;
  const result = await run(['login'], input);
  expect(result.err).toBe('');
  const file = path.join(env.XDG_CONFIG_HOME!, 'drivedl', 'config.json');
  expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  expect((await run(['list'], '', { DRIVEDL_URL: '', DRIVEDL_TOKEN: '' })).code).toBe(0);
});
