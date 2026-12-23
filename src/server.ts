import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { type AppConfig, loadConfig } from './config';
import { DEFAULT_NOTIFY_INACTIVE_SECONDS } from './consts';
import {
  type HttpSecurityOptions,
  extractInlineScriptHashes,
  registerHttpSecurity,
} from './middleware/http-security';
import { registerExternalApi } from './routes/external';
import { registerUploads } from './routes/uploads';
import { ApiTokenStore } from './services/api-tokens';
import { hasAnyMediaRefreshTarget, refreshMediaTargets } from './services/media-refresh';
import { planMediaName } from './services/media-naming';
import { hasConfiguredNotificationChannel } from './services/notifications';
import { PresetStore } from './services/presets';
import { DuplicateTransferError, JobQueueManager } from './services/queue';
import { createDriveDirectory, findDriveUrl, listDriveDirectories } from './services/rclone';
import { JobStore, verifyWritableDirectory } from './services/store';
import { SystemStatsCollector } from './services/system-stats';
import { UploadReceiver } from './services/uploads';
import { configureYtDlpBinary, getYtDlpBinary, updateYtDlp } from './services/ytdlp-binary';
import {
  configureYtDlpCookies,
  deleteYtDlpCookies,
  hasYtDlpCookies,
  saveYtDlpCookies,
} from './services/ytdlp-cookies';
import type {
  CreateJobsRequest,
  DestinationPreset,
  InspectRequest,
  InspectResponse,
  Job,
  QueueState,
  RetryFix,
} from './types';
import { sanitizeHeaders, sanitizeRelativePath } from './utils/security';

const CLEANUP_INTERVAL_MS = 10 * 60_000;

export interface BuildAppOptions {
  config: AppConfig;
  queue: JobQueueManager;
  logger?: boolean | { level: string };
  security?: HttpSecurityOptions;
}

export async function buildApp(opts: BuildAppOptions): Promise<{
  app: FastifyInstance;
  closeSseClients: () => void;
}> {
  const { config, queue } = opts;

  const app = Fastify({
    logger: opts.logger ?? { level: process.env.LOG_LEVEL || 'info' },
    trustProxy: true,
    bodyLimit: 1024 * 1024,
  });

  const publicDir = path.resolve(__dirname, '../public');
  const indexHtmlPath = path.join(publicDir, 'index.html');
  const scriptHashes =
    opts.security?.scriptHashes ??
    (fs.existsSync(indexHtmlPath)
      ? extractInlineScriptHashes(fs.readFileSync(indexHtmlPath, 'utf8'))
      : []);

  registerHttpSecurity(app, { ...opts.security, scriptHashes });

  if (fs.existsSync(publicDir)) {
    await app.register(fastifyStatic, {
      root: publicDir,
      prefix: '/',
    });
  }

  const presets = new PresetStore(config.dataDir);
  const tokens = new ApiTokenStore(config.dataDir);
  app.addHook('onClose', async () => {
    clearInterval(cleanupTimer);
    presets.close();
    tokens.close();
  });
  registerExternalApi(app, { queue, presets, tokens });

  const receiver = new UploadReceiver({
    stagingDir: config.stagingDir,
    minFreeDiskBytes: config.minFreeDiskBytes,
    freeDiskSpace: (neededBytes) => queue.freeDiskSpace(neededBytes),
    onBytes: (bytes) => queue.getTraffic().add('down', bytes),
  });
  registerUploads(app, { queue, receiver });

  const cleanupTimer = setInterval(() => {
    void Promise.all([queue.expireKeptFiles(), receiver.forgetAbandoned()]).catch((err) =>
      app.log.error(err, 'Cleaning up old files failed'),
    );
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  const statsCollector = new SystemStatsCollector(config);
  configureYtDlpCookies(config.dataDir, config.ytDlpCookiesFile);
  configureYtDlpBinary(config.dataDir);

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/stats', async () => {
    const disk = await queue.getDiskStatus().catch(() => ({ freeBytes: 0, totalBytes: 0 }));
    return statsCollector.collect(disk);
  });

  app.get('/api/stats/lifetime', async () => queue.getHistory().lifetime());

  app.get('/api/config', async () => {
    const disk = await queue.getDiskStatus().catch(() => ({ freeBytes: 0, totalBytes: 0 }));
    return {
      rcloneRoot: config.rcloneRoot,
      jellyfinConfigured: Boolean(config.jellyfinUrl && config.jellyfinApiKey),
      rcloneRcConfigured: Boolean(config.rcloneRcUrl),
      audiobookshelfConfigured: Boolean(config.audiobookshelfUrl && config.audiobookshelfApiKey),
      postUploadWebhookConfigured: Boolean(config.postUploadWebhookUrl),
      notificationsConfigured: hasConfiguredNotificationChannel(config),
      notifyInactiveSeconds:
        config.notifyInactiveSeconds ?? DEFAULT_NOTIFY_INACTIVE_SECONDS,
      tmdbConfigured: Boolean(config.tmdbApiKey),
      proxyConfigured: Boolean(config.downloadProxy),
      ytDlpAvailable: (await getYtDlpBinary()) !== null,
      maxConcurrentJobs: config.maxConcurrentJobs,
      minFreeDiskBytes: config.minFreeDiskBytes,
      maxExtractBytes: config.maxExtractBytes,
      disk,
    };
  });

  app.get<{ Querystring: { path?: string; refresh?: string } }>(
    '/api/folders',
    async (request, reply) => {
      try {
        const relPath = sanitizeRelativePath(request.query.path);
        const bypassCache = request.query.refresh === '1' || request.query.refresh === 'true';
        const folders = await listDriveDirectories(config, relPath, bypassCache);
        return {
          root: config.rcloneRoot,
          path: relPath,
          folders,
        };
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );

  app.post<{ Body: { path?: string } }>('/api/folders', async (request, reply) => {
    try {
      const rawPath = typeof request.body?.path === 'string' ? request.body.path : '';
      const created = await createDriveDirectory(config, rawPath);
      return reply.code(201).send({
        root: config.rcloneRoot,
        path: created.path,
        remoteTarget: created.remoteTarget,
      });
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post<{ Body: InspectRequest }>('/api/inspect', async (request, reply) => {
    const controller = new AbortController();
    // The request's own `close` fires as soon as its body is read; the response's fires on disconnect.
    const onClose = () => controller.abort();
    reply.raw.once('close', onClose);
    try {
      const urls = Array.isArray(request.body?.urls) ? request.body.urls : [];
      const headers = sanitizeHeaders(request.body?.headers);
      const registry = queue.getResolverRegistry();
      const [result, disk] = await Promise.all([
        registry.inspectUrls(urls, {
          headers,
          signal: controller.signal,
          proxyUrl: config.downloadProxy,
        }),
        queue.getDiskStatus().catch(() => ({ freeBytes: 0, totalBytes: 0 })),
      ]);

      const totalKnownBytes = result.items.reduce(
        (sum, item) => sum + (item.sizeBytes && item.sizeBytes > 0 ? item.sizeBytes : 0),
        0,
      );
      const fitsOnDisk = disk.freeBytes - totalKnownBytes >= config.minFreeDiskBytes;

      const payload: InspectResponse = {
        items: result.items.map((item) => ({ ...item, headers: undefined })),
        warnings: result.warnings,
        diskFreeBytes: disk.freeBytes,
        minFreeDiskBytes: config.minFreeDiskBytes,
        totalKnownBytes,
        fitsOnDisk,
      };
      return payload;
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    } finally {
      reply.raw.off('close', onClose);
    }
  });

  const ytDlpStatus = async () => {
    const binary = await getYtDlpBinary();
    return {
      available: binary !== null,
      version: binary?.version,
      source: binary?.source,
      cookies: await hasYtDlpCookies(),
    };
  };

  app.get('/api/ytdlp', ytDlpStatus);

  app.post('/api/ytdlp/update', async (_request, reply) => {
    try {
      await updateYtDlp({ proxyUrl: config.downloadProxy });
      return await ytDlpStatus();
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  app.put<{ Body: { cookies?: string } }>('/api/ytdlp/cookies', async (request, reply) => {
    try {
      await saveYtDlpCookies(String(request.body?.cookies ?? ''));
      return { cookies: true };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete('/api/ytdlp/cookies', async () => {
    await deleteYtDlpCookies();
    return { cookies: await hasYtDlpCookies() };
  });

  app.post<{ Body: { names?: string[] } }>('/api/media/preview', async (request) => {
    const names = Array.isArray(request.body?.names) ? request.body.names.slice(0, 50) : [];
    const lookup = queue.getMediaLookup();
    return {
      items: await Promise.all(
        names.map(async (name) => ({
          name: String(name),
          ...(await planMediaName(String(name), { lookup })),
        })),
      ),
    };
  });

  app.get('/api/tokens', async () => ({ tokens: tokens.list() }));

  app.post<{ Body: { name?: string } }>('/api/tokens', async (request, reply) => {
    try {
      return reply.code(201).send(tokens.create(request.body?.name));
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete<{ Params: { id: string } }>('/api/tokens/:id', async (request, reply) => {
    if (tokens.revoke(request.params.id)) return { ok: true };
    return reply.code(404).send({ error: 'Token not found' });
  });

  app.get('/api/presets', async () => ({ presets: presets.list() }));

  app.post<{ Body: Partial<DestinationPreset> }>('/api/presets', async (request, reply) => {
    try {
      return reply.code(201).send({ preset: presets.save(request.body ?? {}) });
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete<{ Params: { id: string } }>('/api/presets/:id', async (request, reply) => {
    if (presets.remove(request.params.id)) return { ok: true };
    return reply.code(404).send({ error: 'Preset not found' });
  });

  app.get('/api/jobs', async () => ({
    jobs: queue.listJobs(),
  }));

  app.post<{ Body: CreateJobsRequest }>('/api/jobs', async (request, reply) => {
    try {
      const jobs = await queue.enqueueJobs(request.body);
      return reply.code(201).send({ jobs });
    } catch (err) {
      if (err instanceof DuplicateTransferError) {
        return reply.code(409).send({ error: err.message, duplicates: err.duplicates });
      }
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get('/api/queue', async () => queue.getState());

  app.post<{ Body: { hold?: string | null } }>('/api/queue/hold', async (request, reply) => {
    const { hold } = request.body ?? {};
    if (hold === null) return queue.releaseHold();
    if (hold === 'finish' || hold === 'pause') return queue.holdQueue(hold);
    return reply.code(400).send({ error: 'hold must be "finish", "pause" or null' });
  });

  app.post('/api/jobs/retry-failed', async () => {
    const retried = await queue.retryAllFailed();
    return { retried };
  });

  app.post('/api/jobs/cancel-all', async () => {
    const cancelled = await queue.cancelAllActive();
    return { cancelled };
  });

  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (request, reply) => {
    try {
      const job = await queue.cancelJob(request.params.id);
      return { job };
    } catch (err) {
      const msg = (err as Error).message;
      return reply.code(msg === 'Job not found' ? 404 : 400).send({ error: msg });
    }
  });

  app.post<{ Params: { id: string } }>('/api/jobs/:id/pause', async (request, reply) => {
    try {
      const job = await queue.pauseJob(request.params.id);
      return { job };
    } catch (err) {
      const msg = (err as Error).message;
      return reply.code(msg === 'Job not found' ? 404 : 400).send({ error: msg });
    }
  });

  app.post<{ Params: { id: string } }>('/api/jobs/:id/resume', async (request, reply) => {
    try {
      const job = await queue.resumeJob(request.params.id);
      return { job };
    } catch (err) {
      const msg = (err as Error).message;
      return reply.code(msg === 'Job not found' ? 404 : 400).send({ error: msg });
    }
  });

  app.post<{ Params: { id: string } }>('/api/jobs/:id/prioritize', async (request, reply) => {
    try {
      const job = await queue.prioritizeJob(request.params.id);
      return { job };
    } catch (err) {
      const msg = (err as Error).message;
      return reply.code(msg === 'Job not found' ? 404 : 400).send({ error: msg });
    }
  });

  app.post<{ Params: { id: string }; Body: RetryFix | undefined }>('/api/jobs/:id/retry', async (request, reply) => {
    try {
      const job = await queue.retryJob(request.params.id, request.body ?? {});
      return { job };
    } catch (err) {
      const msg = (err as Error).message;
      return reply.code(msg === 'Job not found' ? 404 : 400).send({ error: msg });
    }
  });

  app.get<{ Params: { id: string } }>('/api/jobs/:id/drive', async (request, reply) => {
    const job = queue.getJob(request.params.id);
    if (job?.status !== 'completed') {
      return reply.code(404).send({ error: 'That transfer is not finished or was removed' });
    }
    const url =
      (job.uploadedPath &&
        (await findDriveUrl(config, `${job.destinationRemote}/${job.uploadedPath}`))) ||
      (await findDriveUrl(config, job.destinationRemote));
    if (!url) {
      return reply
        .code(404)
        .send({ error: 'This file was moved or deleted, or the remote is not Google Drive' });
    }
    return reply.redirect(url);
  });

  app.delete<{ Params: { id: string } }>('/api/jobs/:id', async (request, reply) => {
    try {
      await queue.deleteJob(request.params.id);
      return { ok: true };
    } catch (err) {
      const msg = (err as Error).message;
      return reply.code(msg === 'Job not found' ? 404 : 400).send({ error: msg });
    }
  });

  app.delete('/api/jobs', async () => {
    const ids = await queue.clearFinished();
    return { removed: ids.length, ids };
  });

  app.post<{ Body: { ids?: string[] } }>('/api/jobs/restore', async (request) => {
    const ids = Array.isArray(request.body?.ids) ? request.body.ids.map(String) : [];
    return { restored: await queue.restoreJobs(ids) };
  });

  const handleMediaRefresh = async (_request: unknown, reply: { code: (s: number) => { send: (b: unknown) => unknown } }) => {
    if (!hasAnyMediaRefreshTarget(config)) {
      return reply.code(400).send({ error: 'No media refresh or webhook target is configured' });
    }
    return refreshMediaTargets(config);
  };

  app.post('/api/jellyfin/refresh', handleMediaRefresh);
  app.post('/api/media/refresh', handleMediaRefresh);

  const sseClients = new Set<ServerResponse>();
  let shuttingDown = false;

  app.get('/api/events', (request, reply) => {
    reply.hijack();
    const res = reply.raw;
    if (shuttingDown) {
      res.writeHead(503);
      res.end();
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    sseClients.add(res);

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent('snapshot', queue.listJobs());
    sendEvent('queue', queue.getState());

    const onJobUpdate = (job: Job) => sendEvent('job', job);
    const onJobsChanged = (jobs: Job[]) => sendEvent('snapshot', jobs);
    const onQueueState = (state: QueueState) => sendEvent('queue', state);

    queue.on('job-update', onJobUpdate);
    queue.on('jobs-changed', onJobsChanged);
    queue.on('queue-state', onQueueState);

    const keepalive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 15_000);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(keepalive);
      sseClients.delete(res);
      queue.off('job-update', onJobUpdate);
      queue.off('jobs-changed', onJobsChanged);
      queue.off('queue-state', onQueueState);
    };

    request.raw.on('close', cleanup);
    res.on('close', cleanup);
  });

  const closeSseClients = () => {
    shuttingDown = true;
    for (const res of sseClients) {
      if (!res.writableEnded) {
        res.end();
      }
    }
    sseClients.clear();
  };

  return { app, closeSseClients };
}

async function main(): Promise<void> {
  const config = loadConfig();
  await verifyWritableDirectory(config.dataDir, 'DATA_DIR');
  await verifyWritableDirectory(config.stagingDir, 'STAGING_DIR');

  const store = new JobStore(config.dataDir);
  const queue = new JobQueueManager(config, store);
  await queue.init();

  const { app, closeSseClients } = await buildApp({ config, queue });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info('Shutting down drive-downloader...');
    closeSseClients();
    await queue.shutdown();
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await app.listen({ port: config.port, host: config.host });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Fatal startup error:', err);
    process.exit(1);
  });
}
