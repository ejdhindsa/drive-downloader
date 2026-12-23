import {
  RefusedError,
  dropUpload,
  fetchUpload,
  openUpload,
  queueUploads,
  sendUploadChunk,
} from '../api/client';
import type { CreateJobsPayload } from '../api/types';
import { toasts } from './toasts.svelte';

const CHUNK_BYTES = 8 * 1024 * 1024;
const RETRY_DELAYS_MS = [1, 2, 5, 10, 20, 30, 30, 30, 60, 60].map((seconds) => seconds * 1000);
const ARCHIVE_PART = /\.(?:part\d+\.rar|rar|r\d{2,3}|z\d{2,3}|zip|(?:7z|zip|rar)\.\d{3,})$/i;

export interface DeviceUpload {
  key: string;
  name: string;
  sizeBytes: number;
  sentBytes: number;
  bytesPerSec: number;
  state: 'waiting' | 'sending' | 'reconnecting';
}

type Options = Omit<CreateJobsPayload, 'urls'>;

/** Resolves after the delay, or at once when the upload is cancelled. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Sends files from this device to the server, one at a time, while the page stays open. */
class DeviceUploads {
  items = $state<DeviceUpload[]>([]);
  private readonly controllers = new Map<string, AbortController>();
  private tail = Promise.resolve();
  private nextKey = 1;
  private wakeLock: WakeLockSentinel | null = null;

  send(files: File[], options: Options): void {
    const batch = files.map((file) => {
      const key = String(this.nextKey++);
      this.controllers.set(key, new AbortController());
      this.items.push({
        key,
        name: file.name,
        sizeBytes: file.size,
        sentBytes: 0,
        bytesPerSec: 0,
        state: 'waiting',
      });
      return { key, file };
    });
    this.tail = this.tail
      .then(() => this.keepAwake())
      .then(() => this.sendBatch(batch, options))
      .then(() => this.releaseWhenIdle());
  }

  cancel(key: string): void {
    this.controllers.get(key)?.abort();
    this.items = this.items.filter((item) => item.key !== key);
  }

  private async sendBatch(
    batch: Array<{ key: string; file: File }>,
    options: Options,
  ): Promise<void> {
    // Archive parts wait for each other, because the server extracts them as one.
    const parts: string[] = [];
    let partsComplete = true;
    for (const { key, file } of batch) {
      const signal = this.controllers.get(key)!.signal;
      const isPart = batch.length > 1 && ARCHIVE_PART.test(file.name);
      try {
        const id = await this.sendFile(key, file, signal);
        if (isPart) parts.push(id);
        else await queueUploads([id], options);
      } catch (err) {
        if (isPart) partsComplete = false;
        if (!signal.aborted) {
          toasts.push('danger', `${file.name}: ${(err as Error).message}`, undefined, 12_000);
        }
      } finally {
        this.controllers.delete(key);
        this.items = this.items.filter((item) => item.key !== key);
      }
    }
    if (parts.length === 0) return;
    if (!partsComplete) {
      toasts.push('danger', 'One archive part did not arrive, so the others were discarded.');
      await Promise.all(parts.map((id) => dropUpload(id).catch(() => {})));
      return;
    }
    await queueUploads(parts, options).catch((err: Error) => toasts.push('danger', err.message));
  }

  private async sendFile(key: string, file: File, signal: AbortSignal): Promise<string> {
    const item = this.items.find((candidate) => candidate.key === key);
    if (!item || signal.aborted) throw new Error('Cancelled');
    item.state = 'sending';
    const { id } = await openUpload(file.name, file.size);
    try {
      let failures = 0;
      while (item.sentBytes < file.size) {
        const offset = item.sentBytes;
        const startedAt = performance.now();
        try {
          const chunk = file.slice(offset, offset + CHUNK_BYTES);
          const { receivedBytes } = await sendUploadChunk(id, offset, chunk, signal);
          item.bytesPerSec = ((receivedBytes - offset) * 1000) / (performance.now() - startedAt);
          item.sentBytes = receivedBytes;
          item.state = 'sending';
          failures = 0;
        } catch (err) {
          const isTemporary = !(err instanceof RefusedError) || [409, 429, 502, 503, 504].includes(err.status);
          if (signal.aborted || !isTemporary || failures >= RETRY_DELAYS_MS.length) throw err;
          item.state = 'reconnecting';
          item.bytesPerSec = 0;
          await wait(RETRY_DELAYS_MS[failures], signal);
          failures += 1;
          item.sentBytes = await fetchUpload(id).then(
            (status) => status.receivedBytes,
            (reason) => {
              if (reason instanceof RefusedError && reason.status === 404) throw reason;
              return offset;
            },
          );
        }
      }
      return id;
    } catch (err) {
      await dropUpload(id).catch(() => {});
      throw err;
    }
  }

  /** Phones suspend the page, and the upload with it, when the screen turns off. */
  private async keepAwake(): Promise<void> {
    if (this.wakeLock && !this.wakeLock.released) return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
    } catch {
      // Not every browser has it, and it needs a secure page. The upload works without.
    }
  }

  private releaseWhenIdle(): void {
    if (this.items.length === 0) void this.wakeLock?.release().catch(() => {});
  }
}

export const deviceUploads = new DeviceUploads();
