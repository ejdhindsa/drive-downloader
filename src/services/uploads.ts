import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { DiskStatus } from '../types';
import { sanitizeFilename } from '../utils/security';

const ABANDONED_AFTER_MS = 6 * 60 * 60_000;
const MAX_OPEN_UPLOADS = 100;

interface DeviceUpload {
  id: string;
  name: string;
  dir: string;
  sizeBytes: number;
  receivedBytes: number;
  lastActiveAt: number;
  busy: boolean;
}

export interface UploadStatus {
  id: string;
  sizeBytes: number;
  receivedBytes: number;
}

export class UploadError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    /** Where the client should continue from. */
    readonly receivedBytes?: number,
  ) {
    super(message);
  }
}

/** Files arriving from the user's own device, in chunks so a dropped connection can continue. */
export class UploadReceiver {
  private readonly uploads = new Map<string, DeviceUpload>();

  constructor(
    private readonly opts: {
      stagingDir: string;
      minFreeDiskBytes: number;
      freeDiskSpace: (neededBytes: number) => Promise<DiskStatus>;
      onBytes?: (bytes: number) => void;
    },
  ) {}

  async open(input: { name?: string; sizeBytes?: number }): Promise<UploadStatus> {
    const name = sanitizeFilename(input.name);
    if (!name) throw new UploadError('The file needs a name', 400);
    const sizeBytes = Number(input.sizeBytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
      throw new UploadError(`"${name}" is empty`, 400);
    }
    if (this.uploads.size >= MAX_OPEN_UPLOADS) {
      throw new UploadError('Too many files are being sent at once', 429);
    }

    const promised = [...this.uploads.values()].reduce(
      (sum, upload) => sum + upload.sizeBytes - upload.receivedBytes,
      0,
    );
    const needed = sizeBytes + promised + this.opts.minFreeDiskBytes;
    const { freeBytes } = await this.opts.freeDiskSpace(needed);
    if (freeBytes < needed) {
      throw new UploadError(`Insufficient VPS disk space for "${name}"`, 507);
    }

    const id = crypto.randomUUID();
    const dir = path.join(this.opts.stagingDir, id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, name), '');
    const upload = {
      id, name, dir, sizeBytes, receivedBytes: 0, lastActiveAt: Date.now(), busy: false,
    };
    this.uploads.set(id, upload);
    return this.describe(upload);
  }

  status(id: string): UploadStatus {
    return this.describe(this.find(id));
  }

  async receive(id: string, offset: number, body: Readable): Promise<UploadStatus> {
    const upload = this.find(id);
    if (upload.busy) throw new UploadError('This file is already being received', 409);
    if (offset !== upload.receivedBytes) {
      throw new UploadError('Continue from the last byte received', 409, upload.receivedBytes);
    }
    upload.busy = true;
    const filePath = path.join(upload.dir, upload.name);
    const { sizeBytes } = upload;
    let written = 0;
    try {
      await pipeline(
        body,
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            written += chunk.length;
            if (offset + written > sizeBytes) {
              throw new UploadError('The file is larger than announced', 400);
            }
            yield chunk;
          }
        },
        createWriteStream(filePath, { flags: 'r+', start: offset }),
      );
    } finally {
      // After a dropped connection, only bytes that reached the disk count.
      upload.receivedBytes = Math.min((await fs.stat(filePath)).size, sizeBytes);
      upload.lastActiveAt = Date.now();
      upload.busy = false;
      this.opts.onBytes?.(upload.receivedBytes - offset);
    }
    return this.describe(upload);
  }

  /** Hands complete files over; the caller moves them out before `forget`. */
  collect(ids: string[]): Array<{ name: string; path: string }> {
    const uploads = [...new Set(ids)].map((id) => this.find(id));
    if (uploads.length === 0) throw new UploadError('Send at least one file', 400);
    const names = new Set<string>();
    for (const upload of uploads) {
      if (upload.busy || upload.receivedBytes !== upload.sizeBytes) {
        throw new UploadError(`"${upload.name}" has not arrived completely`, 409);
      }
      if (names.has(upload.name)) {
        throw new UploadError(`Two files are called "${upload.name}"`, 400);
      }
      names.add(upload.name);
    }
    return uploads.map(({ name, dir }) => ({ name, path: path.join(dir, name) }));
  }

  async forget(ids: string[]): Promise<void> {
    for (const id of ids) {
      const upload = this.uploads.get(id);
      if (!upload) continue;
      this.uploads.delete(id);
      await fs.rm(upload.dir, { recursive: true, force: true });
    }
  }

  async forgetAbandoned(now = Date.now()): Promise<void> {
    const old = [...this.uploads.values()].filter(
      (upload) => !upload.busy && now - upload.lastActiveAt > ABANDONED_AFTER_MS,
    );
    await this.forget(old.map((upload) => upload.id));
  }

  private find(id: string): DeviceUpload {
    const upload = this.uploads.get(id);
    if (!upload) throw new UploadError('The server no longer has this file. Send it again.', 404);
    return upload;
  }

  private describe({ id, sizeBytes, receivedBytes }: DeviceUpload): UploadStatus {
    return { id, sizeBytes, receivedBytes };
  }
}
