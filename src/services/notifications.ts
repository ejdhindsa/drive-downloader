import type { AppConfig } from '../config';
import type { Job } from '../types';
import { type DnsLookupFn, safeFetch } from '../utils/security';

export interface JobNotification {
  kind: 'completed' | 'failed';
  job: Pick<
    Job,
    'id' | 'resolvedFilename' | 'destinationRemote' | 'error' | 'errorInfo' | 'resolverName'
  >;
}

export interface NotificationDispatchResult {
  sent: string[];
  errors: string[];
}

interface DispatchOptions {
  fetchFn?: typeof fetch;
  lookupFn?: DnsLookupFn;
}

export interface Alert {
  title: string;
  summary: string;
  isProblem: boolean;
  fields?: Array<{ name: string; value: string; inline: boolean }>;
}

const MAX_LISTED_JOBS = 10;
const QUIET_MS = 4_000;
const MAX_WAIT_MS = 20_000;

export function hasConfiguredNotificationChannel(config: AppConfig): boolean {
  return Boolean(
    config.discordWebhookUrl ||
      config.ntfyUrl ||
      (config.telegramBotToken && config.telegramChatId),
  );
}

function describeFailure(job: JobNotification['job']): string {
  if (!job.errorInfo) return job.error || 'Transfer failed';
  return `${job.errorInfo.title}. ${job.errorInfo.hint}`;
}

function buildAlert(events: JobNotification[]): Alert {
  const failed = events.filter((event) => event.kind === 'failed');
  const hasFailure = failed.length > 0;
  const nameOf = (event: JobNotification) => event.job.resolvedFilename || 'Transfer';

  if (events.length === 1) {
    const [event] = events;
    const { job } = event;
    return {
      title: hasFailure ? 'Transfer Failed' : 'Transfer Completed',
      summary: hasFailure
        ? `${nameOf(event)} failed: ${describeFailure(job)}`
        : `${nameOf(event)} uploaded to ${job.destinationRemote}`,
      isProblem: hasFailure,
      fields: [
        { name: 'Destination', value: job.destinationRemote, inline: true },
        ...(job.resolverName ? [{ name: 'Source', value: job.resolverName, inline: true }] : []),
      ],
    };
  }

  const finished = events.length - failed.length;
  const lines = [...failed, ...events.filter((event) => event.kind === 'completed')].map((event) =>
    event.kind === 'failed'
      ? `✗ ${nameOf(event)}: ${event.job.errorInfo?.title ?? describeFailure(event.job)}`
      : `✓ ${nameOf(event)}`,
  );
  if (lines.length > MAX_LISTED_JOBS) {
    const hidden = lines.length - MAX_LISTED_JOBS;
    lines.splice(MAX_LISTED_JOBS, hidden, `and ${hidden} more`);
  }
  const counts = [finished > 0 && `${finished} finished`, hasFailure && `${failed.length} failed`];
  const destinations = [...new Set(events.map((event) => event.job.destinationRemote))];
  return {
    title: `Transfers: ${counts.filter(Boolean).join(', ')}`,
    summary: lines.join('\n'),
    isProblem: hasFailure,
    fields: [{ name: 'Destination', value: destinations.slice(0, 5).join('\n'), inline: false }],
  };
}

export async function dispatchNotifications(
  config: AppConfig,
  events: JobNotification[],
  opts: DispatchOptions = {},
): Promise<NotificationDispatchResult> {
  return events.length > 0
    ? sendAlert(config, buildAlert(events), opts)
    : { sent: [], errors: [] };
}

/** Sends one message to every channel that is set up. Failures are reported, never thrown. */
export async function sendAlert(
  config: AppConfig,
  { title, summary, isProblem, fields = [] }: Alert,
  opts: DispatchOptions = {},
): Promise<NotificationDispatchResult> {
  const result: NotificationDispatchResult = { sent: [], errors: [] };

  const post = async (
    channel: string,
    url: string,
    secret: string,
    headers: Record<string, string>,
    body: string,
  ) => {
    try {
      const { response } = await safeFetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'drive-downloader/1.0', ...headers },
        body,
        timeoutMs: 10_000,
        ...opts,
      });
      await response.body?.cancel().catch(() => {});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      result.sent.push(channel);
    } catch (err) {
      const message = (err as Error).message.replaceAll(secret, '[REDACTED]');
      result.errors.push(`${channel}: ${message}`);
    }
  };
  const json = { 'Content-Type': 'application/json' };
  const tasks: Array<Promise<void>> = [];

  if (config.discordWebhookUrl) {
    const embed = {
      title,
      description: summary.slice(0, 4000),
      color: isProblem ? 0xef4444 : 0x22c55e,
      fields,
      timestamp: new Date().toISOString(),
    };
    const url = config.discordWebhookUrl;
    const body = JSON.stringify({ username: 'Drive Downloader', embeds: [embed] });
    tasks.push(post('discord', url, url, json, body));
  }
  if (config.ntfyUrl) {
    const headers = {
      Title: title,
      Priority: isProblem ? 'high' : 'default',
      Tags: isProblem ? 'warning' : 'white_check_mark',
    };
    tasks.push(post('ntfy', config.ntfyUrl, config.ntfyUrl, headers, summary));
  }
  if (config.telegramBotToken && config.telegramChatId) {
    const token = config.telegramBotToken;
    const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
    const text = `${title}\n${summary}`.slice(0, 4000);
    const body = JSON.stringify({ chat_id: config.telegramChatId, text });
    tasks.push(post('telegram', url, token, json, body));
  }

  await Promise.all(tasks);
  return result;
}

/** Groups transfers that end close together, so a folder of 50 files is one message, not 50. */
export class NotificationBatcher {
  private pending: JobNotification[] = [];
  private timer: NodeJS.Timeout | undefined;
  private oldestAt = 0;

  constructor(
    private readonly send: (events: JobNotification[]) => Promise<NotificationDispatchResult>,
    private readonly quietMs = QUIET_MS,
    private readonly maxWaitMs = MAX_WAIT_MS,
  ) {}

  add(event: JobNotification): void {
    if (this.pending.length === 0) this.oldestAt = Date.now();
    this.pending.push(event);
    clearTimeout(this.timer);
    const remaining = this.oldestAt + this.maxWaitMs - Date.now();
    this.timer = setTimeout(
      () => void this.flush(),
      Math.max(0, Math.min(this.quietMs, remaining)),
    );
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    const events = this.pending;
    this.pending = [];
    if (events.length === 0) return;
    const { errors } = await this.send(events);
    for (const error of errors) console.error(`Could not send the alert to ${error}`);
  }
}
