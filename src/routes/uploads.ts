import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Readable } from 'node:stream';
import { MIB } from '../consts';
import type { JobQueueManager } from '../services/queue';
import { UploadError, type UploadReceiver } from '../services/uploads';
import type { CreateJobsRequest } from '../types';

const UPLOADS_PREFIX = '/api/uploads';
const MAX_CHUNK_BYTES = 64 * MIB;

function sendError(reply: FastifyReply, err: unknown): FastifyReply {
  const { message } = err as Error;
  if (!(err instanceof UploadError)) return reply.code(400).send({ error: message });
  return reply.code(err.statusCode).send({ error: message, receivedBytes: err.receivedBytes });
}

/** Files from the user's own device: open one, send it in chunks, then queue what arrived. */
export function registerUploads(
  app: FastifyInstance,
  deps: { queue: JobQueueManager; receiver: UploadReceiver },
): void {
  const { queue, receiver } = deps;

  void app.register(
    async (api) => {
      api.addContentTypeParser('application/octet-stream', (_request, payload, done) =>
        done(null, payload),
      );

      api.post<{ Body: { name?: string; sizeBytes?: number } }>('/', async (request, reply) => {
        try {
          return reply.code(201).send(await receiver.open(request.body ?? {}));
        } catch (err) {
          return sendError(reply, err);
        }
      });

      api.get<{ Params: { id: string } }>('/:id', async (request, reply) => {
        try {
          return receiver.status(request.params.id);
        } catch (err) {
          return sendError(reply, err);
        }
      });

      api.put<{ Params: { id: string }; Querystring: { offset?: string }; Body: Readable }>(
        '/:id',
        { bodyLimit: MAX_CHUNK_BYTES },
        async (request, reply) => {
          try {
            const offset = Number(request.query.offset);
            return await receiver.receive(request.params.id, offset, request.body);
          } catch (err) {
            return sendError(reply, err);
          }
        },
      );

      api.delete<{ Params: { id: string } }>('/:id', async (request) => {
        await receiver.forget([request.params.id]);
        return { ok: true };
      });

      api.post<{ Body: Omit<CreateJobsRequest, 'urls'> & { ids?: string[] } }>(
        '/queue',
        async (request, reply) => {
          try {
            const { ids = [], ...options } = request.body;
            const jobs = await queue.enqueueUploads(options, receiver.collect(ids));
            await receiver.forget(ids);
            return reply.code(201).send({ jobs });
          } catch (err) {
            return sendError(reply, err);
          }
        },
      );
    },
    { prefix: UPLOADS_PREFIX },
  );
}
