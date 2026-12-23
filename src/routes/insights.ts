import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppConfig } from '../config';
import type { HealthMonitor } from '../services/health';
import { hasConfiguredNotificationChannel, sendAlert } from '../services/notifications';
import { DuplicateTransferError, type JobQueueManager } from '../services/queue';
import { findDriveUrl } from '../services/rclone';
import type { TrafficLimit } from '../types';

export async function redirectToDrive(
  reply: FastifyReply,
  config: AppConfig,
  file: { destination: string; uploadedPath?: string },
): Promise<FastifyReply> {
  const url =
    (file.uploadedPath && (await findDriveUrl(config, `${file.destination}/${file.uploadedPath}`))) ||
    (await findDriveUrl(config, file.destination));
  return url
    ? reply.redirect(url)
    : reply.code(404).send({
        error: 'This file was moved or deleted, or the remote is not Google Drive',
      });
}

/** History, yearly review, monthly traffic and the health check. */
export function registerInsights(
  app: FastifyInstance,
  deps: { config: AppConfig; queue: JobQueueManager; health: HealthMonitor },
): void {
  const { config, queue, health } = deps;

  app.get<{ Querystring: { q?: string; offset?: string } }>('/api/history', async (request) =>
    queue.getHistory().search(request.query.q, Number(request.query.offset)),
  );

  app.post<{ Params: { id: string } }>('/api/history/:id/again', async (request, reply) => {
    try {
      const repeat = queue.getHistory().buildRepeat(request.params.id, config.rcloneRoot);
      return reply.code(201).send({ jobs: await queue.enqueueJobs(repeat) });
    } catch (err) {
      const code = err instanceof DuplicateTransferError ? 409 : 400;
      return reply.code(code).send({ error: (err as Error).message });
    }
  });

  app.get<{ Params: { id: string } }>('/api/history/:id/drive', async (request, reply) => {
    const file = queue.getHistory().findUpload(request.params.id);
    if (!file) return reply.code(404).send({ error: 'That transfer is not in the history' });
    return redirectToDrive(reply, config, file);
  });

  app.get('/api/stats/lifetime', async () => queue.getHistory().lifetime());

  app.get<{ Params: { year: string } }>('/api/stats/year/:year', async (request, reply) => {
    const year = Number(request.params.year);
    if (!Number.isInteger(year) || year < 2000 || year > 9999) {
      return reply.code(400).send({ error: 'Not a year' });
    }
    return queue.getHistory().yearReview(year, config.rcloneRoot);
  });

  app.get('/api/traffic', async () => queue.getTraffic().status());

  app.put<{ Body: Partial<TrafficLimit> }>('/api/traffic/limit', async (request, reply) => {
    try {
      return queue.getTraffic().setLimit(request.body ?? {});
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get('/api/health/report', async () => ({ report: health.lastReport() ?? null }));
  app.post('/api/health/report', async () => ({ report: await health.run() }));

  app.post('/api/alerts/test', async (_request, reply) => {
    if (!hasConfiguredNotificationChannel(config)) {
      return reply.code(400).send({ error: 'No Discord, ntfy or Telegram alert is set up' });
    }
    return sendAlert(config, {
      title: 'Test alert',
      summary: 'Drive Downloader can reach you here.',
      isProblem: false,
    });
  });
}
