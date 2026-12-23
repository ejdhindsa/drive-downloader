import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from '../config';
import { type ResolverRegistry, createResolverRegistry } from '../resolvers/registry';
import type { UrlResolver } from '../resolvers/types';
import { JobQueueManager } from '../services/queue';
import { JobStore } from '../services/store';
import type { CreateJobsRequest, Job } from '../types';

export function makeConfig(tmpDir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    rcloneRoot: 'gdrive:Media',
    rcloneConfig: path.join(tmpDir, 'rclone.conf'),
    stagingDir: path.join(tmpDir, 'staging'),
    dataDir: path.join(tmpDir, 'data'),
    maxConcurrentJobs: 1,
    minFreeDiskBytes: 1024,
    maxExtractBytes: 1024 ** 3,
    downloadProxy: '',
    jellyfinUrl: '',
    jellyfinApiKey: '',
    rcloneRcUrl: '',
    ...overrides,
  };
}

export async function waitFor(check: () => boolean | undefined, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * Fake tools. `aria2c` and `rclone` log their arguments and copy files into a local "Drive" folder;
 * `7zz` opens anything with the password "secret"; `ffprobe` calls every video healthy.
 */
async function installStubBinaries(binDir: string): Promise<void> {
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(
    path.join(binDir, 'aria2c'),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$STUB_DIR/aria2c.log"
for a in "$@"; do
  case "$a" in --dir=*) d="\${a#--dir=}";; --out=*) o="\${a#--out=}";; http*) u="$a";; esac
done
if [ -f "$STUB_DIR/aria2c.fail" ]; then cat "$STUB_DIR/aria2c.fail"; exit 1; fi
[ -n "$o" ] || o="\${u##*/}"
if [ -f "$STUB_DIR/aria2c.body" ]; then cp "$STUB_DIR/aria2c.body" "$d/$o"; else printf 'payload' > "$d/$o"; fi
`,
    { mode: 0o755 },
  );
  await fs.writeFile(
    path.join(binDir, '7zz'),
    `#!/bin/sh
if [ "$1" = l ]; then printf -- '----------\\nPath = film.mkv\\nSize = 7\\n'; exit 0; fi
for a in "$@"; do case "$a" in -o*) d="\${a#-o}";; -psecret) ok=1;; esac; done
[ -n "$ok" ] || { echo 'Enter password:'; echo 'Break signaled'; exit 255; }
printf 'payload' > "$d/film.mkv"
`,
    { mode: 0o755 },
  );
  await fs.writeFile(
    path.join(binDir, 'ffprobe'),
    `#!/bin/sh
if [ -f "$STUB_DIR/ffprobe.fail" ]; then exit 1; fi
case "$*" in
  *packet=*) echo 6990;;
  *) printf '{"format":{"duration":"7000"},"streams":[{"codec_type":"video"}]}';;
esac
`,
    { mode: 0o755 },
  );
  await fs.writeFile(
    path.join(binDir, 'rclone'),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$STUB_DIR/rclone.log"
[ "$1" = --config ] && shift 2
case "$1" in
  lsf) cat "$STUB_DIR/remote-files" 2>/dev/null; exit 0;;
  lsjson) cat "$STUB_DIR/lsjson" 2>/dev/null || exit 3; exit 0;;
  move)
    if [ -f "$STUB_DIR/rclone.fail" ]; then cat "$STUB_DIR/rclone.fail"; exit 1; fi
    mkdir -p "$STUB_DIR/drive" && cp -R "$2"/. "$STUB_DIR/drive/" && find "$2" -type f -delete;;
esac
`,
    { mode: 0o755 },
  );
}

export interface QueueHarness {
  tmpDir: string;
  stubDir: string;
  config: AppConfig;
  queue: JobQueueManager;
  registry: ResolverRegistry;
  log: (tool: 'aria2c' | 'rclone') => Promise<string>;
  enqueue: (req: Partial<CreateJobsRequest> & { urls: string[] }) => Promise<Job[]>;
  waitForStatus: (id: string, status: Job['status']) => Promise<Job>;
  restart: () => Promise<JobQueueManager>;
  close: () => Promise<void>;
}

export async function createQueueHarness(
  opts: { config?: Partial<AppConfig>; resolvers?: UrlResolver[] } = {},
): Promise<QueueHarness> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'drive-dl-harness-'));
  const stubDir = path.join(tmpDir, 'stub');
  const binDir = path.join(tmpDir, 'bin');
  await fs.mkdir(stubDir, { recursive: true });
  await installStubBinaries(binDir);

  const previousPath = process.env.PATH;
  process.env.PATH = `${binDir}${path.delimiter}${previousPath}`;
  process.env.STUB_DIR = stubDir;

  const config = makeConfig(tmpDir, opts.config);
  const registry = createResolverRegistry(opts.resolvers ?? [], false);
  const direct = async () =>
    new Response(null, { status: 200, headers: { 'content-length': '7' } });
  const resolveUrl = registry.resolveUrl.bind(registry);
  registry.resolveUrl = (url, ctx) => resolveUrl(url, { ...ctx, fetchFn: direct as typeof fetch });

  const start = async () => {
    const queue = new JobQueueManager(config, new JobStore(config.dataDir), registry);
    await queue.init();
    return queue;
  };

  const harness: QueueHarness = {
    tmpDir,
    stubDir,
    config,
    registry,
    queue: await start(),
    log: (tool) => fs.readFile(path.join(stubDir, `${tool}.log`), 'utf8').catch(() => ''),
    enqueue: (req) =>
      harness.queue.enqueueJobs({
        folder: 'Movies',
        mode: 'staged',
        autoExtract: false,
        autoRefreshJellyfin: false,
        ...req,
      }),
    waitForStatus: async (id, status) => {
      await waitFor(() => harness.queue.getJob(id)?.status === status);
      return harness.queue.getJob(id)!;
    },
    restart: async () => {
      harness.queue = await start();
      return harness.queue;
    },
    close: async () => {
      await harness.queue.shutdown();
      process.env.PATH = previousPath;
      delete process.env.STUB_DIR;
      await fs.rm(tmpDir, { recursive: true, force: true });
    },
  };
  return harness;
}
