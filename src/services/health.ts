import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import type { AppConfig } from '../config';
import { GIB } from '../consts';
import type { DiskStatus, HealthCheck, HealthReport, HealthState } from '../types';
import { safeFetch } from '../utils/security';
import { resolve7zBinary, resolveBinary } from './extractor';
import { hasConfiguredNotificationChannel, sendAlert } from './notifications';
import { SettingsStore } from './settings';
import { verifyWritableDirectory } from './store';
import { extractRcloneRemote } from './system-stats';
import { getYtDlpBinary } from './ytdlp-binary';

const execFileAsync = promisify(execFile);
const REPORT_KEY = 'health-report';
const DAY_MS = 24 * 60 * 60_000;
const TICK_MS = 15 * 60_000;
const TIMEOUT_MS = 15_000;
const YTDLP_OLD_AFTER_DAYS = 60;

type Result = { state: HealthState; detail: string };

const ok = (detail: string): Result => ({ state: 'ok', detail });
const warning = (detail: string): Result => ({ state: 'warning', detail });
const failed = (detail: string): Result => ({ state: 'failed', detail });
const off = (detail = 'Not set up'): Result => ({ state: 'off', detail });

/** `rclone` settings of one remote, or null when the file is encrypted or cannot be read. */
export function readRemoteSection(conf: string, remote: string): Map<string, string> | null {
  if (/^RCLONE_ENCRYPT_V/m.test(conf)) return null;
  const lines = conf.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `[${remote}]`);
  if (start === -1) return null;
  const section = new Map<string, string>();
  for (const line of lines.slice(start + 1)) {
    if (line.trim().startsWith('[')) break;
    const split = line.indexOf('=');
    if (split > 0) section.set(line.slice(0, split).trim(), line.slice(split + 1).trim());
  }
  return section;
}

async function checkDrive(config: AppConfig): Promise<Result> {
  try {
    await execFileAsync(
      'rclone',
      ['--config', config.rcloneConfig, 'lsf', '--dirs-only', '--max-depth', '1', config.rcloneRoot],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
    );
  } catch (err) {
    const lastLine = String((err as { stderr?: string }).stderr ?? '').trim().split('\n').pop();
    const reason = lastLine?.replace(/^[\d/]+ [\d:]+ \w+ *: /, '') || (err as Error).message;
    return failed(`Cannot open ${config.rcloneRoot}. ${reason}`);
  }
  const remote = extractRcloneRemote(config.rcloneRoot).replace(/:$/, '');
  const conf = await fs.readFile(config.rcloneConfig, 'utf8').catch(() => '');
  const section = readRemoteSection(conf, remote);
  if (section?.get('type') === 'drive' && !section.get('client_id')) {
    return warning(
      "Works, but it uses rclone's shared Google key, which rclone is retiring. Create your own: https://rclone.org/drive/#making-your-own-client-id",
    );
  }
  return ok(`${config.rcloneRoot} opens`);
}

async function checkDisk(config: AppConfig, getDisk: () => Promise<DiskStatus>): Promise<Result> {
  await verifyWritableDirectory(config.stagingDir, 'STAGING_DIR');
  const { freeBytes } = await getDisk();
  const free = `${(freeBytes / GIB).toFixed(1)} GB free`;
  if (freeBytes < config.minFreeDiskBytes) {
    return failed(`${free}. Transfers wait below ${(config.minFreeDiskBytes / GIB).toFixed(0)} GB.`);
  }
  return freeBytes < config.minFreeDiskBytes * 1.5 ? warning(`${free}, close to the limit`) : ok(free);
}

async function checkYtDlp(now: number): Promise<Result> {
  const binary = await getYtDlpBinary();
  if (!binary) return failed('Not installed');
  const [year, month, day] = binary.version.split('.').map(Number);
  const ageDays = Math.floor((now - Date.UTC(year, month - 1, day)) / DAY_MS);
  if (!Number.isFinite(ageDays)) return warning('Installed, but it does not report a version');
  return ageDays > YTDLP_OLD_AFTER_DAYS
    ? warning(`Version ${binary.version} is ${ageDays} days old. Update it below.`)
    : ok(`Version ${binary.version}`);
}

async function checkTools(): Promise<Result> {
  const tools = ['aria2c', 'ffmpeg', 'ffprobe', 'unzip', 'bsdtar'];
  const missing: string[] = [];
  for (const tool of tools) {
    await resolveBinary([tool]).catch(() => missing.push(tool));
  }
  await resolve7zBinary().catch(() => missing.push('7zip'));
  return missing.length > 0 ? failed(`Missing: ${missing.join(', ')}`) : ok('All installed');
}

async function checkUrl(url: string, headers: Record<string, string> = {}): Promise<Result> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(
    () => null,
  );
  if (!response) return failed('Cannot be reached');
  await response.body?.cancel().catch(() => {});
  if (response.ok) return ok('Answers');
  return response.status === 401 || response.status === 403
    ? failed('Refused the API key')
    : failed(`Answered HTTP ${response.status}`);
}

/** Reads each channel without posting to it. ntfy has no such call, so only its server is checked. */
async function checkAlerts(config: AppConfig): Promise<Result> {
  if (!hasConfiguredNotificationChannel(config)) return off();
  const channels: Array<[string, string]> = [];
  if (config.discordWebhookUrl) channels.push(['Discord', config.discordWebhookUrl]);
  if (config.telegramBotToken && config.telegramChatId) {
    const token = encodeURIComponent(config.telegramBotToken);
    const chat = encodeURIComponent(config.telegramChatId);
    channels.push(['Telegram', `https://api.telegram.org/bot${token}/getChat?chat_id=${chat}`]);
  }
  if (config.ntfyUrl) channels.push(['ntfy', new URL('/v1/health', config.ntfyUrl).toString()]);

  const problems: string[] = [];
  for (const [name, url] of channels) {
    try {
      const { response } = await safeFetch(url, { timeoutMs: TIMEOUT_MS });
      await response.body?.cancel().catch(() => {});
      if (!response.ok) problems.push(`${name} answered HTTP ${response.status}`);
    } catch {
      problems.push(`${name} cannot be reached`);
    }
  }
  return problems.length > 0
    ? failed(problems.join('. '))
    : ok(`${channels.map(([name]) => name).join(', ')} ready`);
}

export class HealthMonitor {
  private readonly settings: SettingsStore;
  private running: Promise<HealthReport> | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly config: AppConfig,
    private readonly getDisk: () => Promise<DiskStatus>,
  ) {
    this.settings = new SettingsStore(config.dataDir);
  }

  /** Checks once a day, also when the server restarts often. */
  startDaily(): void {
    const tick = () => {
      const last = Date.parse(this.lastReport()?.checkedAt ?? '');
      if (Number.isFinite(last) && Date.now() - last < DAY_MS) return;
      void this.run({ alert: true }).catch((err) => console.error('Health check failed:', err));
    };
    this.timer = setInterval(tick, TICK_MS);
    this.timer.unref();
    tick();
  }

  lastReport(): HealthReport | undefined {
    return this.settings.get<HealthReport>(REPORT_KEY);
  }

  run(opts: { alert?: boolean } = {}): Promise<HealthReport> {
    this.running ??= this.collect(opts).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async collect({ alert }: { alert?: boolean }): Promise<HealthReport> {
    const { config } = this;
    const checks: Array<[id: string, name: string, check: () => Promise<Result>]> = [
      ['drive', 'Google Drive', () => checkDrive(config)],
      ['disk', 'Server disk', () => checkDisk(config, this.getDisk)],
      ['tools', 'Download tools', checkTools],
      ['ytdlp', 'yt-dlp', () => checkYtDlp(Date.now())],
      ['alerts', 'Alerts', () => checkAlerts(config)],
      [
        'jellyfin',
        'Jellyfin',
        async () =>
          config.jellyfinUrl && config.jellyfinApiKey
            ? checkUrl(`${config.jellyfinUrl}/System/Info`, {
                Authorization: `MediaBrowser Token="${config.jellyfinApiKey}"`,
              })
            : off(),
      ],
      [
        'audiobookshelf',
        'Audiobookshelf',
        async () =>
          config.audiobookshelfUrl && config.audiobookshelfApiKey
            ? checkUrl(`${config.audiobookshelfUrl}/api/libraries`, {
                Authorization: `Bearer ${config.audiobookshelfApiKey}`,
              })
            : off(),
      ],
    ];
    const results = await Promise.all(
      checks.map(async ([id, name, check]): Promise<HealthCheck> => {
        const result = await check().catch((err: Error) => failed(err.message));
        return { id, name, ...result };
      }),
    );

    const report = { checkedAt: new Date().toISOString(), checks: results };
    const before = this.lastReport();
    this.settings.set(REPORT_KEY, report);
    if (alert) await this.alertAboutNewProblems(before, report);
    return report;
  }

  /** A problem that lasts a week should be one message, not seven. */
  private async alertAboutNewProblems(
    before: HealthReport | undefined,
    report: HealthReport,
  ): Promise<void> {
    const known = new Set(
      before?.checks.filter((check) => check.state === 'failed').map((check) => check.id),
    );
    const news = report.checks.filter((check) => check.state === 'failed' && !known.has(check.id));
    if (news.length === 0) return;
    await sendAlert(this.config, {
      title: 'Daily check found a problem',
      summary: news.map((check) => `✗ ${check.name}: ${check.detail}`).join('\n'),
      isProblem: true,
    });
  }

  close(): void {
    clearInterval(this.timer);
    this.settings.close();
  }
}
