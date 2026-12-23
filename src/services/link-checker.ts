import type { ResolverRegistry } from '../resolvers/registry';
import type { Job, JobErrorInfo, LinkCheck, ResolvedTarget } from '../types';
import { describeJobError } from './job-errors';

const CHECK_TIMEOUT_MS = 45_000;
// Anything else may work when the job's turn comes.
const LASTING_PROBLEMS = new Set([
  'gone',
  'private',
  'refused',
  'human-check',
  'bot-check',
  'source-quota',
  'blocked-address',
  'web-page',
]);

// Resolving a 1fichier link uses up the wait between two free downloads.
const COSTLY_HOSTS = /(?:^|\.)1fichier\.com$/i;

function isCostly(rawUrl: string): boolean {
  try {
    return COSTLY_HOSTS.test(new URL(rawUrl).hostname);
  } catch {
    return true;
  }
}

function findProblem(items: ResolvedTarget[]): JobErrorInfo | undefined {
  const status = /HTTP [45]\d\d/.exec(items[0]?.note ?? '');
  if (status) return describeJobError(status[0]);
  return items.length === 1 && items[0].mimeType === 'text/html' && !items[0].engine
    ? describeJobError('The site sent a web page instead of the file')
    : undefined;
}

export interface LinkCheckerDeps {
  registry: ResolverRegistry;
  proxyUrl: string;
  nextJob: () => Job | undefined;
  onChecked: (job: Job) => void;
}

/** Looks at waiting links one at a time, so a dead one shows up now instead of hours later. */
export class LinkChecker {
  private running = false;
  private readonly stopped = new AbortController();

  constructor(private readonly deps: LinkCheckerDeps) {}

  static shouldCheck(job: Job): boolean {
    return (
      job.status === 'queued' &&
      !job.linkCheck &&
      !job.downloadComplete &&
      // A link that came with cookies may work only once.
      job.headers.length === 0 &&
      ![job.url, ...(job.partUrls ?? [])].some(isCostly)
    );
  }

  wake(): void {
    if (this.running || this.stopped.signal.aborted) return;
    this.running = true;
    void this.run().finally(() => {
      this.running = false;
    });
  }

  stop(): void {
    this.stopped.abort();
  }

  private async run(): Promise<void> {
    while (!this.stopped.signal.aborted) {
      const job = this.deps.nextJob();
      if (!job) return;
      job.linkCheck = {};
      const result = await this.check(job);
      if (this.stopped.signal.aborted) return;
      if (job.status !== 'queued') continue;
      job.linkCheck = result.linkCheck;
      if (result.filename && !job.customFilename) job.resolvedFilename = result.filename;
      this.deps.onChecked(job);
    }
  }

  private async check(job: Job): Promise<{ linkCheck: LinkCheck; filename?: string }> {
    const urls = job.partUrls ?? [job.url];
    let sizeBytes: number | undefined = 0;
    let files = 0;
    let filename: string | undefined;
    try {
      for (const url of urls) {
        const { items } = await this.deps.registry.resolveUrl(url, {
          headers: [],
          proxyUrl: this.deps.proxyUrl,
          inspectOnly: true,
          signal: AbortSignal.any([this.stopped.signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
        });
        const problem = findProblem(items);
        if (problem && LASTING_PROBLEMS.has(problem.code)) return { linkCheck: { problem } };
        for (const item of items) {
          sizeBytes = item.sizeBytes && sizeBytes !== undefined ? sizeBytes + item.sizeBytes : undefined;
        }
        files += items.length;
        if (urls.length === 1 && items.length === 1) filename = items[0].filename;
      }
    } catch (err) {
      const problem = describeJobError((err as Error).message);
      return { linkCheck: LASTING_PROBLEMS.has(problem.code) ? { problem } : {} };
    }
    return { linkCheck: { sizeBytes, files }, filename };
  }
}
