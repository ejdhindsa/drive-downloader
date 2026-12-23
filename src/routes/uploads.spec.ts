import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildApp } from '../server';
import { type QueueHarness, createQueueHarness } from '../testing/harness';

let harness: QueueHarness;
let app: FastifyInstance;

beforeEach(async () => {
  harness = await createQueueHarness();
  ({ app } = await buildApp({
    config: harness.config,
    queue: harness.queue,
    logger: false,
    security: { rateLimitMaxRequests: 6 },
  }));
});
afterEach(async () => {
  await app.close();
  await harness.close();
});

const open = async (name: string, sizeBytes: number) =>
  app.inject({ method: 'POST', url: '/api/uploads', payload: { name, sizeBytes } });
const send = (id: string, offset: number, body: string) =>
  app.inject({
    method: 'PUT',
    url: `/api/uploads/${id}?offset=${offset}`,
    headers: { 'content-type': 'application/octet-stream' },
    payload: Buffer.from(body),
  });
const queueFiles = (ids: string[], options: object = {}) =>
  app.inject({
    method: 'POST',
    url: '/api/uploads/queue',
    payload: { ids, folder: 'Movies', autoExtract: true, ...options },
  });

it('receives a file in chunks and moves it to Drive', async () => {
  const { id } = (await open('holiday.bin', 10)).json();
  for (let i = 0; i < 10; i += 1) {
    expect((await send(id, i, String(i))).json().receivedBytes).toBe(i + 1);
  }
  const res = await queueFiles([id], { existingSubfolder: '2026' });
  expect(res.statusCode).toBe(201);
  const [job] = res.json().jobs;
  expect(job).toMatchObject({ origin: 'upload', destinationRemote: 'gdrive:Media/Movies/2026' });

  await harness.waitForStatus(job.id, 'completed');
  expect(await fs.readFile(path.join(harness.stubDir, 'drive', 'holiday.bin'), 'utf8')).toBe('0123456789');
  expect(await harness.log('aria2c')).toBe('');
  expect(await fs.readdir(harness.config.stagingDir)).toEqual([]);
});

it('says where to continue after a wrong offset, and refuses extra bytes', async () => {
  const { id } = (await open('a.bin', 4)).json();
  await send(id, 0, 'ab');
  const wrong = await send(id, 0, 'ab');
  expect([wrong.statusCode, wrong.json().receivedBytes]).toEqual([409, 2]);
  expect((await queueFiles([id])).statusCode).toBe(409);
  expect((await send(id, 2, 'cdef')).statusCode).toBe(400);
});

it('keeps archive parts together', async () => {
  const ids: string[] = [];
  for (const name of ['pack.part1.rar', 'pack.part2.rar']) {
    const { id } = (await open(name, 1)).json();
    await send(id, 0, 'x');
    ids.push(id);
  }
  const { jobs } = (await queueFiles(ids)).json();
  expect(jobs).toHaveLength(1);
  expect(jobs[0].resolvedFilename).toBe('pack.rar');
});

it('cannot be told to write outside its folder', async () => {
  expect((await open('../../evil.sh', 1)).statusCode).toBe(400);
  expect((await open('ok.bin', 1024 ** 5)).statusCode).toBe(507);
  expect((await send('../jobs', 0, 'x')).statusCode).toBe(404);
});

it('asks for the files again when they expired', async () => {
  await fs.writeFile(path.join(harness.stubDir, 'rclone.fail'), 'storageQuotaExceeded');
  const { id } = (await open('a.bin', 1)).json();
  await send(id, 0, 'x');
  const [job] = (await queueFiles([id])).json().jobs;
  await harness.waitForStatus(job.id, 'failed');
  await harness.queue.expireKeptFiles(Date.now() + 25 * 60 * 60_000);
  await expect(harness.queue.retryJob(job.id)).rejects.toThrow(/Send them again/);
});
