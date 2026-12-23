import type { FastifyInstance, FastifyReply } from 'fastify';
import { EXTERNAL_API_PREFIX } from '../middleware/http-security';
import type { ApiTokenStore } from '../services/api-tokens';
import type { PresetStore } from '../services/presets';
import { DuplicateTransferError, type JobQueueManager } from '../services/queue';
import type { CreateJobsRequest, Job } from '../types';
import { extractLinks } from '../utils/links';

export interface ExternalJobsRequest extends Partial<CreateJobsRequest> {
  /** Preset id or name. Anything else in the request overrides it. */
  preset?: string;
  /** Destination such as `Movies/4K`, instead of `folder` plus a subfolder. */
  path?: string;
}

const JOB_ACTIONS = {
  cancel: 'cancelJob',
  pause: 'pauseJob',
  resume: 'resumeJob',
  retry: 'retryJob',
  prioritize: 'prioritizeJob',
} as const;

function buildRequest(body: ExternalJobsRequest, presets: PresetStore): CreateJobsRequest {
  const { preset: presetName, path, ...rest } = body;
  const preset = presetName ? presets.find(presetName) : undefined;
  if (presetName && !preset) throw new Error(`There is no preset called "${presetName}"`);

  const destination = path ?? (rest.folder ? undefined : preset?.path);
  const [folder = '', ...subfolders] = (destination ?? '').split('/').filter(Boolean);
  const request = {
    mode: 'staged' as const,
    autoExtract: true,
    autoRefreshJellyfin: true,
    urls: [],
    ...preset?.options,
    ...rest,
    ...(destination ? { folder, existingSubfolder: subfolders.join('/') } : {}),
  };
  if (!request.folder) throw new Error('Choose a preset or a destination folder');
  return request as CreateJobsRequest;
}

function sendError(reply: FastifyReply, err: unknown): FastifyReply {
  const message = (err as Error).message;
  if (err instanceof DuplicateTransferError) {
    return reply.code(409).send({ error: message, duplicates: err.duplicates });
  }
  return reply.code(message === 'Job not found' ? 404 : 400).send({ error: message });
}

/** Routes for the CLI and the browser extension. Every one of them needs an API token. */
export function registerExternalApi(
  app: FastifyInstance,
  deps: { queue: JobQueueManager; presets: PresetStore; tokens: ApiTokenStore },
): void {
  const { queue, presets, tokens } = deps;

  void app.register(
    async (api) => {
      api.addHook('onRequest', async (request, reply) => {
        if (!tokens.verify(request.headers.authorization)) {
          return reply.code(401).send({ error: 'Missing, wrong or revoked API token' });
        }
      });

      api.get('/presets', async () => ({ presets: presets.list() }));
      api.get('/jobs', async () => ({ jobs: queue.listJobs() }));

      api.get<{ Params: { id: string } }>('/jobs/:id', async (request, reply) => {
        const job = queue.getJob(request.params.id);
        return job ? { job } : sendError(reply, new Error('Job not found'));
      });

      api.post<{ Body: ExternalJobsRequest }>('/jobs', async (request, reply) => {
        try {
          const jobs = await queue.enqueueJobs(buildRequest(request.body ?? {}, presets));
          return reply.code(201).send({ jobs });
        } catch (err) {
          return sendError(reply, err);
        }
      });

      // For the iPhone share sheet: takes any text, and answers with a sentence to show.
      api.post<{ Body: { text?: string } & ExternalJobsRequest }>('/share', async (request, reply) => {
        const { text = '', ...options } = request.body ?? {};
        reply.type('text/plain; charset=utf-8');
        const urls = extractLinks(String(text));
        if (urls.length === 0) return reply.code(400).send('There is no link in what you shared.');
        try {
          const jobs = await queue.enqueueJobs(buildRequest({ ...options, urls }, presets));
          const folder = [jobs[0].folder, jobs[0].subfolder].filter(Boolean).join('/');
          const what = jobs.length === 1 ? jobs[0].resolvedFilename : `${jobs.length} links`;
          return reply.code(201).send(`Sent ${what} to ${folder}.`);
        } catch (err) {
          const code = err instanceof DuplicateTransferError ? 409 : 400;
          return reply.code(code).send(`Not sent: ${(err as Error).message}.`);
        }
      });

      for (const [action, method] of Object.entries(JOB_ACTIONS)) {
        api.post<{ Params: { id: string } }>(`/jobs/:id/${action}`, async (request, reply) => {
          try {
            const job: Job = await queue[method](request.params.id);
            return { job };
          } catch (err) {
            return sendError(reply, err);
          }
        });
      }
    },
    { prefix: EXTERNAL_API_PREFIX },
  );
}
