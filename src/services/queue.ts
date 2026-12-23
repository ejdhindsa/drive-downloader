import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config';
import {
  DEFAULT_MAX_CONCURRENT_UPLOADS,
  GIB,
  MIB,
  REDACTED_VALUE,
} from '../consts';
import type {
  ConflictPolicy,
  CreateJobsRequest,
  CustomHeader,
  DiskStatus,
  DuplicateMatch,
  Job,
  JobProgress,
  JobSource,
  QueueHold,
  QueueState,
  ResolvedTarget,
  RetryFix,
  TrafficStatus,
} from '../types';
import { parseChecksum, verifyChecksum } from '../utils/checksum';
import { attachAbortKill } from '../utils/process';
import {
  isSensitiveHeaderName,
  mayForwardCredentials,
  redactHeaders,
  redactJobForOutput,
  redactProxyUrl,
  sanitizeFilename,
  sanitizeFolderName,
  sanitizeHeaders,
  sanitizeRelativePath,
  validatePublicUrl,
} from '../utils/security';
import { createResolverRegistry, type ResolverRegistry } from '../resolvers/registry';
import type { ResolverContext } from '../resolvers/types';
import {
  detectArchiveFormat,
  extractArchive,
  groupMultipartUrls,
  type MultipartGroup,
  pickEntryArchiveFile,
  sanitizeArchivePassword,
} from './extractor';
import { assertPlayableVideos, assertRealFile, findRiskyFiles } from './file-checks';
import { TransferHistory } from './history';
import { describeJobError } from './job-errors';
import { LinkChecker } from './link-checker';
import { type MediaLookup, organizeMediaFiles } from './media-naming';
import { refreshMediaTargets } from './media-refresh';
import { NotificationBatcher, dispatchNotifications, sendAlert } from './notifications';
import {
  assertNoSkippedFiles,
  listRemainingFiles,
  listRemoteFileNames,
  resolveLocalCollisions,
  runRcloneCopyUrl,
  runRcloneMove,
} from './rclone';
import { SettingsStore } from './settings';
import {
  type JobStore,
  isActiveOrQueuedStatus,
  isUnfinishedStatus,
  trimJobHistory,
  verifyWritableDirectory,
} from './store';
import { createTmdbLookup } from './tmdb';
import { TrafficMeter } from './traffic';
import { type UploadTuning, planUpload, readAvailableMemory } from './upload-memory';
import { runYtDlpDownload, sanitizeYtDlpFormat, sanitizeYtDlpOptions } from './ytdlp';

function parseSizeToBytes(rawValue: string, unit: string): number {
  const num = Number.parseFloat(rawValue);
  if (!Number.isFinite(num)) return 0;
  switch (unit) {
    case 'B':
      return Math.round(num);
    case 'KiB':
      return Math.round(num * 1024);
    case 'MiB':
      return Math.round(num * MIB);
    case 'GiB':
      return Math.round(num * GIB);
    case 'TiB':
      return Math.round(num * 1024 ** 4);
    case 'KB':
      return Math.round(num * 1000);
    case 'MB':
      return Math.round(num * 1000 ** 2);
    case 'GB':
      return Math.round(num * 1000 ** 3);
    default:
      return Math.round(num);
  }
}

function parseEtaToSeconds(rawEta: string): number | null {
  if (!rawEta) return null;
  let total = 0;
  let matched = false;
  const regex = /(\d+)([dhms])/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(rawEta)) !== null) {
    matched = true;
    const val = Number.parseInt(m[1], 10);
    if (m[2] === 'd') total += val * 86400;
    else if (m[2] === 'h') total += val * 3600;
    else if (m[2] === 'm') total += val * 60;
    else if (m[2] === 's') total += val;
  }
  return matched ? total : null;
}

export function parseAria2ProgressLine(line: string): JobProgress | null {
  const match = line.match(
    /([\d.]+)(TiB|GiB|MiB|KiB|GB|MB|KB|B)\/([\d.]+)(TiB|GiB|MiB|KiB|GB|MB|KB|B)\((\d+)%\).*?DL:([\d.]+)(TiB|GiB|MiB|KiB|GB|MB|KB|B)(?:.*?ETA:([0-9dhms]+))?/,
  );
  if (!match) return null;

  const bytesDone = parseSizeToBytes(match[1], match[2]);
  const bytesTotal = parseSizeToBytes(match[3], match[4]);
  const percent = Number.parseInt(match[5], 10);
  const speedBytesPerSec = parseSizeToBytes(match[6], match[7]);
  const etaSeconds = match[8] ? parseEtaToSeconds(match[8]) : null;

  return {
    percent: Number.isFinite(percent) ? Math.min(100, percent) : 0,
    bytesDone,
    bytesTotal,
    speedBytesPerSec,
    etaSeconds,
  };
}

function defaultProgress(): JobProgress {
  return {
    percent: 0,
    bytesDone: 0,
    bytesTotal: 0,
    speedBytesPerSec: 0,
    etaSeconds: null,
  };
}

function guessNameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const last = parsed.pathname.split('/').filter(Boolean).pop();
    if (last) return decodeURIComponent(last);
    return parsed.hostname;
  } catch {
    return rawUrl.slice(0, 60);
  }
}

/**
 * aria2c reports a failure as an "Exception" line, usually followed by a "->" line with the cause.
 * The URL is dropped because it can hold tokens, and words in it would mislead the error hints.
 */
export function parseAria2ErrorLine(line: string): string | null {
  const match = /^(?:Exception:|->|\[ERROR\]) ?(?:\[[^\]]*\] )?(.*)$/.exec(line.trim());
  if (!match) return null;
  return match[1].replace(/\bURI=\S+/g, '').replace(/CUID#\d+ - /, '').trim() || null;
}

export function buildAria2Args(
  job: Pick<Job, 'url' | 'customFilename' | 'headers'>,
  stagingDir: string,
  proxyUrl?: string,
): string[] {
  const args = [
    `--dir=${stagingDir}`,
    '--allow-overwrite=true',
    '--auto-file-renaming=false',
    '--content-disposition-default-utf8=true',
    '--max-connection-per-server=16',
    '--split=16',
    '--min-split-size=1M',
    '--continue=true',
    '--max-tries=5',
    '--retry-wait=3',
    '--summary-interval=1',
    '--console-log-level=notice',
    '--download-result=full',
    '--follow-torrent=false',
    '--follow-metalink=false',
    '--enable-dht=false',
    '--enable-dht6=false',
    '--bt-enable-lpd=false',
    '--enable-peer-exchange=false',
    '--seed-time=0',
  ];

  if (proxyUrl) {
    args.push(`--all-proxy=${proxyUrl}`);
  }
  if (job.customFilename) {
    args.push(`--out=${job.customFilename}`);
  }
  for (const h of job.headers) {
    args.push(`--header=${h.name}: ${h.value}`);
  }
  args.push(job.url);
  return args;
}

/** User headers belong to the URL they were entered for, so credentials stay behind on other hosts. */
export function headersForTarget(
  requestedUrl: string,
  target: Pick<ResolvedTarget, 'downloadUrl' | 'headers'>,
  userHeaders: CustomHeader[],
): CustomHeader[] {
  const base = mayForwardCredentials(requestedUrl, target.downloadUrl)
    ? userHeaders
    : userHeaders.filter((h) => !isSensitiveHeaderName(h.name));
  return mergeExecutionHeaders(base, target.headers);
}

function mergeExecutionHeaders(
  base: CustomHeader[],
  extra?: CustomHeader[],
): CustomHeader[] {
  if (!extra || extra.length === 0) return base;
  const seen = new Set(base.map((h) => h.name.toLowerCase()));
  const merged = [...base];
  for (const h of extra) {
    if (!seen.has(h.name.toLowerCase())) {
      merged.push(h);
      seen.add(h.name.toLowerCase());
    }
  }
  return merged;
}

/** Undefined as soon as one size is unknown, because a partial total would mislead. */
function totalSizeOf(items: Array<ResolvedTarget | undefined>): number | undefined {
  let total = 0;
  for (const item of items) {
    if (!item?.sizeBytes) return undefined;
    total += item.sizeBytes;
  }
  return total;
}

const MAX_EXPANDED_ITEMS = 200;

const AUTO_RETRY_DELAYS_MS = [10_000, 30_000, 2 * 60_000, 5 * 60_000, 15 * 60_000];
const MAX_TIMER_MS = 2 ** 31 - 1;

const JOB_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const LOST_CREDENTIALS_MESSAGE =
  'This job used a login header or archive password, which are never saved to disk. Queue the link again.';

const LOST_UPLOAD_MESSAGE = 'The files you sent are no longer on the server. Send them again.';

/** The single file or folder a user would want to open, or '' when there are several. */
function describeUpload(files: string[], job: Job): string {
  if (files.length === 1) return files[0];
  const topLevel = new Set(files.map((file) => file.split(path.sep)[0]));
  if (topLevel.size === 1) return [...topLevel][0];
  return files.includes(job.resolvedFilename ?? '') ? job.resolvedFilename! : '';
}

const TRASH_TTL_MS = 60_000;
const KEEP_FAILED_FILES_MS = 24 * 60 * 60_000;
const PARTIAL_FILE = /\.(?:aria2|part|ytdl)$/;
const HOLD_KEY = 'queue-hold';
// The kept file is what the site sent by mistake, so trying it again cannot help.
const FETCH_AGAIN_CODES = new Set(['web-page', 'human-check', 'broken-video', 'archive-damaged']);
const MAX_SCHEDULE_DAYS = 30;

function sanitizeStartAt(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const time = Date.parse(raw);
  if (!Number.isFinite(time)) throw new Error('Start time is not a valid date');
  if (time <= Date.now()) return undefined;
  if (time > Date.now() + MAX_SCHEDULE_DAYS * 86_400_000) {
    throw new Error(`Start time must be within ${MAX_SCHEDULE_DAYS} days`);
  }
  return new Date(time).toISOString();
}

type TransferSettings = Omit<CreateJobsRequest, 'urls'>;

function parseDestination(req: TransferSettings) {
  const folder = sanitizeFolderName(req.folder);
  const subfolder = [req.existingSubfolder, req.newSubfolder]
    .map(sanitizeRelativePath)
    .filter(Boolean)
    .join('/');
  return { folder, subfolder, relativeDir: [folder, subfolder].filter(Boolean).join('/') };
}

function parseTransferSettings(req: TransferSettings) {
  const mode: Job['mode'] = req.mode === 'direct' ? 'direct' : 'staged';
  const isStaged = mode === 'staged';
  const autoExtract = isStaged && Boolean(req.autoExtract);
  const archivePassword = sanitizeArchivePassword(req.archivePassword);
  return {
    mode,
    conflictPolicy: parseConflictPolicy(req.conflictPolicy),
    ytDlpFormat: isStaged ? sanitizeYtDlpFormat(req.ytDlpFormat) : undefined,
    ytDlpOptions: isStaged ? sanitizeYtDlpOptions(req.ytDlpOptions) : undefined,
    autoExtract,
    autoRefreshJellyfin: Boolean(req.autoRefreshJellyfin),
    renameMedia: isStaged && req.renameMedia ? true : undefined,
    archivePassword: autoExtract ? archivePassword : undefined,
  };
}

function parseConflictPolicy(raw: string | undefined): ConflictPolicy {
  return raw === 'overwrite' || raw === 'rename' ? raw : 'skip';
}

/** The password itself stays in memory; the job only remembers that it needs one. */
function jobFieldsOf({ archivePassword, ...fields }: ReturnType<typeof parseTransferSettings>) {
  return { ...fields, hasArchivePassword: archivePassword ? true : undefined };
}

export class DuplicateTransferError extends Error {
  constructor(readonly duplicates: DuplicateMatch[]) {
    super(
      duplicates.length === 1
        ? `"${duplicates[0].filename}" is already ${duplicates[0].state === 'active' ? 'in the queue' : 'downloaded'}`
        : `${duplicates.length} links are already queued or downloaded`,
    );
  }
}

export class JobQueueManager extends EventEmitter {
  private readonly config: AppConfig;
  private readonly store: JobStore;
  private history: TransferHistory | null = null;
  private settings: SettingsStore | null = null;
  private traffic: TrafficMeter | null = null;
  private readonly linkChecker: LinkChecker;
  private hold: QueueHold | null = null;
  private readonly resolverRegistry: ResolverRegistry;
  private jobs: Job[] = [];
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly activeRuns = new Set<Promise<void>>();
  private readonly lastEmitAt = new Map<string, number>();
  // Keep raw sensitive headers and archive passwords in memory only.
  private readonly liveHeaders = new Map<string, CustomHeader[]>();
  private readonly livePasswords = new Map<string, string>();
  private readonly pausedIds = new Set<string>();
  /** Downloads stopped by `holdQueue('pause')`, which go back to waiting instead of cancelling. */
  private readonly heldIds = new Set<string>();
  private readonly notifications: NotificationBatcher;
  private readonly uploadPhaseIds = new Set<string>();
  private readonly uploadWaiters: Array<() => void> = [];
  private uploadsRunning = 0;
  private readonly trash = new Map<string, Job>();
  private mediaLookup: MediaLookup | undefined;
  private wakeTimer: NodeJS.Timeout | undefined;
  private prioritySeq = 1;
  private shuttingDown = false;

  constructor(
    config: AppConfig,
    store: JobStore,
    resolverRegistry?: ResolverRegistry,
  ) {
    super();
    this.config = config;
    this.store = store;
    this.resolverRegistry = resolverRegistry ?? createResolverRegistry();
    this.notifications = new NotificationBatcher((events) => dispatchNotifications(config, events));
    this.linkChecker = new LinkChecker({
      registry: this.resolverRegistry,
      proxyUrl: config.downloadProxy,
      nextJob: () => [...this.jobs].reverse().find((job) => LinkChecker.shouldCheck(job)),
      onChecked: (job) => this.emitJob(job, true),
    });
  }

  getResolverRegistry(): ResolverRegistry {
    return this.resolverRegistry;
  }

  getHistory(): TransferHistory {
    if (!this.history) throw new Error('The queue has not started');
    return this.history;
  }

  getTraffic(): TrafficMeter {
    if (!this.traffic) throw new Error('The queue has not started');
    return this.traffic;
  }

  getState(): QueueState {
    const speeds = this.history?.typicalSpeeds();
    return {
      hold: this.hold,
      downloadBytesPerSec: speeds?.downloadBytesPerSec ?? null,
      uploadBytesPerSec: speeds?.uploadBytesPerSec ?? null,
    };
  }

  /** Nothing new starts until `releaseHold`. Uploads and extraction always run to their end. */
  holdQueue(hold: QueueHold): QueueState {
    this.setHold(hold);
    if (hold === 'pause') {
      for (const job of this.jobs) {
        const controller = this.activeControllers.get(job.id);
        const canContinueLater = job.status === 'resolving' || job.status === 'downloading';
        if (!controller || job.mode !== 'staged' || !canContinueLater) continue;
        this.heldIds.add(job.id);
        controller.abort();
      }
    }
    return this.getState();
  }

  releaseHold(): QueueState {
    this.setHold(null);
    this.pumpQueue();
    return this.getState();
  }

  private setHold(hold: QueueHold | null): void {
    this.hold = hold;
    this.settings?.set(HOLD_KEY, hold);
    this.emit('queue-state', this.getState());
  }

  private warnAboutTraffic(status: TrafficStatus): void {
    const used = (status.countedBytes / GIB).toFixed(0);
    void sendAlert(this.config, {
      title: status.percent! >= 100 ? 'Monthly traffic limit reached' : 'Monthly traffic is running low',
      summary: `About ${used} GB of ${status.limitGb} GB used this month (${Math.round(status.percent!)}%).`,
      isProblem: true,
    });
  }

  async init(): Promise<void> {
    await verifyWritableDirectory(this.config.stagingDir, 'STAGING_DIR');
    this.jobs = (await this.store.init()).map(redactJobForOutput);
    this.history = new TransferHistory(this.config.dataDir);
    this.history.backfill(this.jobs);
    this.settings = new SettingsStore(this.config.dataDir);
    this.hold = this.settings.get<QueueHold | null>(HOLD_KEY) ?? null;
    this.traffic = new TrafficMeter(this.config.dataDir, (status) => this.warnAboutTraffic(status));
    for (const job of this.jobs) {
      if (isActiveOrQueuedStatus(job.status)) await this.recoverInterruptedJob(job);
    }
    await this.expireKeptFiles();
    await this.removeOrphanedStaging();
    await this.store.save(this.jobs);
    this.pumpQueue();
  }

  /** Called on a timer by the server, and at startup. */
  async expireKeptFiles(now = Date.now()): Promise<void> {
    const expired = this.jobs.filter((job) => job.keptUntil && Date.parse(job.keptUntil) <= now);
    for (const job of expired) await this.dropKeptFiles(job, 'The kept files expired');
    if (expired.length > 0) await this.store.save(this.jobs);
  }

  private async dropKeptFiles(job: Job, reason: string): Promise<void> {
    await this.discardStaging(job);
    this.appendLog(job, `${reason} and were deleted`);
    this.emitJob(job, true);
  }

  /** Kept files are a convenience, so they go first when a transfer needs the room. */
  async freeDiskSpace(neededBytes: number): Promise<DiskStatus> {
    let disk = await this.getDiskStatus();
    const kept = this.jobs
      .filter((job) => job.keptUntil && !this.activeControllers.has(job.id))
      .sort((a, b) => a.keptUntil!.localeCompare(b.keptUntil!));
    for (const job of kept) {
      if (disk.freeBytes >= neededBytes) break;
      await this.dropKeptFiles(job, 'The kept files were in the way of another transfer');
      disk = await this.getDiskStatus();
    }
    return disk;
  }

  /** Only touches folders named like a job id, in case STAGING_DIR is shared with something else. */
  private async removeOrphanedStaging(): Promise<void> {
    const activeRuns = new Map(this.jobs.map((job) => [job.id, job.stagingRun]));
    const entries = await fs.readdir(this.config.stagingDir, { withFileTypes: true });
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isDirectory() || !JOB_ID_PATTERN.test(entry.name)) continue;
      const jobDir = path.join(this.config.stagingDir, entry.name);
      const activeRun = activeRuns.get(entry.name);
      const runs = activeRun ? await fs.readdir(jobDir) : [];
      const stale = activeRun
        ? runs.filter((run) => run !== activeRun).map((run) => path.join(jobDir, run))
        : [jobDir];
      for (const dir of stale) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        removed += 1;
      }
    }
    if (removed > 0) console.info(`Removed ${removed} orphaned staging folder(s)`);
  }

  private async recoverInterruptedJob(job: Job): Promise<void> {
    if (this.hasLostCredentials(job)) {
      job.stoppedAt = job.status;
      job.status = 'failed';
      job.phaseLabel = 'Interrupted';
      job.error = LOST_CREDENTIALS_MESSAGE;
      job.errorInfo = describeJobError(job.error);
      job.finishedAt = new Date().toISOString();
      await this.discardStaging(job);
      this.appendLog(job, `ERROR: ${job.error}`);
      return;
    }
    if (job.status === 'queued') return;
    this.appendLog(job, 'Server restarted; continuing this job');
    job.status = 'queued';
    job.phaseLabel = 'Queued';
  }

  /** Credentials live in memory only, so a job that needs them cannot survive a restart. */
  private hasLostCredentials(job: Job): boolean {
    const lostHeaders =
      !job.downloadComplete &&
      job.headers.some((h) => h.value === REDACTED_VALUE) &&
      !this.liveHeaders.has(job.id);
    const lostPassword =
      job.hasArchivePassword && job.uploadDir === undefined && !this.livePasswords.has(job.id);
    return lostHeaders || Boolean(lostPassword);
  }

  private async assertRunnable(job: Job): Promise<void> {
    if (this.hasLostCredentials(job)) throw new Error(LOST_CREDENTIALS_MESSAGE);
    if (job.origin !== 'upload') await validatePublicUrl(job.url);
    else if (!job.downloadComplete) throw new Error(LOST_UPLOAD_MESSAGE);
  }

  private async discardStaging(job: Job): Promise<void> {
    job.stagingRun = undefined;
    job.uploadDir = undefined;
    job.downloadComplete = undefined;
    job.prepared = undefined;
    job.keptUntil = undefined;
    await this.removeJobStagingDirs(job.id);
  }

  listJobs(): Job[] {
    return this.jobs.map(redactJobForOutput);
  }

  getJob(id: string): Job | undefined {
    const job = this.jobs.find((j) => j.id === id);
    return job ? redactJobForOutput(job) : undefined;
  }

  private findJobInternal(id: string): Job | undefined {
    return this.jobs.find((j) => j.id === id);
  }

  async getDiskStatus(): Promise<DiskStatus> {
    await fs.mkdir(this.config.stagingDir, { recursive: true });
    const stats = await fs.statfs(this.config.stagingDir);
    const bsize = Number(stats.bsize);
    return {
      freeBytes: Number(stats.bavail) * bsize,
      totalBytes: Number(stats.blocks) * bsize,
    };
  }

  async enqueueJobs(req: CreateJobsRequest): Promise<Job[]> {
    const urls = [...new Set((req.urls ?? []).map((u) => u.trim()).filter(Boolean))];
    if (urls.length === 0) {
      throw new Error('At least one URL is required');
    }
    if (urls.length > 50) {
      throw new Error('Cannot queue more than 50 URLs in a single batch');
    }

    const { folder, subfolder, relativeDir } = parseDestination(req);
    const customFilename = sanitizeFilename(req.customFilename);

    if (urls.length > 1 && customFilename) {
      throw new Error('Custom filename cannot be used when queuing multiple URLs at once');
    }

    const perUrlFilenames = new Map<string, string>();
    if (req.customFilenames && typeof req.customFilenames === 'object') {
      for (const [rawKey, rawVal] of Object.entries(req.customFilenames)) {
        const key = rawKey.trim();
        if (!key || typeof rawVal !== 'string') continue;
        const cleanVal = sanitizeFilename(rawVal);
        if (!cleanVal) continue;
        perUrlFilenames.set(key, cleanVal);
        try {
          perUrlFilenames.set(new URL(key).toString(), cleanVal);
        } catch {
          // Non-URL key is still retained under its trimmed literal form.
        }
      }
    }

    const startAt = sanitizeStartAt(req.startAt);
    const checksum = parseChecksum(req.checksum);
    if (checksum && urls.length > 1) {
      throw new Error('A checksum can only be used with a single URL');
    }
    if (checksum && req.mode === 'direct') {
      throw new Error('Checksums are only supported in Staged mode');
    }
    const sources = new Map<string, JobSource>();
    for (const [rawKey, source] of Object.entries(req.sources ?? {})) {
      if (typeof source?.url !== 'string' || !urls.includes(rawKey)) continue;
      const [key, parsedSource] = await Promise.all([
        validatePublicUrl(rawKey),
        validatePublicUrl(source.url),
      ]);
      sources.set(key.toString(), {
        url: parsedSource.toString(),
        name: typeof source.name === 'string' ? source.name : undefined,
      });
    }

    const rawHeaders = sanitizeHeaders(req.headers);
    const redactedHeaders = redactHeaders(rawHeaders);
    const settings = parseTransferSettings(req);
    const { mode, autoExtract, archivePassword } = settings;
    if (mode === 'direct' && rawHeaders.length > 0) {
      throw new Error(
        'Custom HTTP headers are only supported in Staged mode (rclone copyurl applies --header globally to Google Drive API requests)',
      );
    }

    // Validate all URLs (including SSRF DNS lookup) before accepting the batch.
    const validatedUrls: string[] = [];
    for (const rawUrl of urls) {
      const parsed = await validatePublicUrl(rawUrl);
      validatedUrls.push(parsed.toString());
    }

    if (!req.allowDuplicates) {
      const duplicates = validatedUrls.flatMap((url) => this.findDuplicate(url) ?? []);
      if (duplicates.length > 0) throw new DuplicateTransferError(duplicates);
    }

    const destinationRemote = `${this.config.rcloneRoot}/${relativeDir}`;
    const now = new Date().toISOString();

    const groupedEntries: MultipartGroup[] = autoExtract
      ? groupMultipartUrls(validatedUrls)
      : validatedUrls.map((url) => ({ urls: [url] }));

    const created: Job[] = groupedEntries.map((entry) => {
      const id = crypto.randomUUID();
      const url = entry.urls[0];
      const partUrls = entry.urls.length > 1 ? entry.urls : undefined;
      const jobCustomFilename = partUrls
        ? undefined
        : customFilename || perUrlFilenames.get(url);
      if (rawHeaders.length > 0) {
        this.liveHeaders.set(id, rawHeaders);
      }
      if (archivePassword) {
        this.livePasswords.set(id, archivePassword);
      }
      const jobSources = entry.urls.flatMap((u) => (sources.has(u) ? [[u, sources.get(u)!]] : []));
      const modeDesc = partUrls ? `${mode} mode, ${partUrls.length}-part archive` : `${mode} mode`;
      return {
        id,
        url,
        partUrls,
        sources: jobSources.length > 0 ? Object.fromEntries(jobSources) : undefined,
        folder,
        subfolder,
        destinationRemote,
        customFilename: jobCustomFilename,
        resolvedFilename: jobCustomFilename || entry.groupName || guessNameFromUrl(url),
        ...jobFieldsOf(settings),
        checksum,
        headers: redactedHeaders,
        status: 'queued',
        phaseLabel: startAt ? 'Scheduled' : 'Queued',
        notBefore: startAt,
        progress: defaultProgress(),
        logs: [`[${now}] Queued (${modeDesc}) -> ${destinationRemote}`],
        createdAt: now,
      };
    });

    // Prepend newest jobs in reverse batch order so batch order matches visual order.
    this.jobs = trimJobHistory([...created.slice().reverse(), ...this.jobs]);
    await this.store.save(this.jobs);
    this.emit('jobs-changed', this.listJobs());
    this.pumpQueue();
    this.linkChecker.wake();

    return created.map(redactJobForOutput);
  }

  /** Queues files that are already on the server because the user sent them from a device. */
  async enqueueUploads(
    req: Omit<CreateJobsRequest, 'urls'>,
    files: Array<{ name: string; path: string }>,
  ): Promise<Job[]> {
    if (files.length === 0) throw new Error('Send at least one file');
    const settings = parseTransferSettings({ ...req, mode: 'staged' });
    const { relativeDir, ...destination } = parseDestination(req);
    const now = new Date().toISOString();
    const byName = new Map(files.map((file) => [file.name, file]));
    const groups: MultipartGroup[] = settings.autoExtract
      ? groupMultipartUrls([...byName.keys()], new Map([...byName.keys()].map((n) => [n, n])))
      : [...byName.keys()].map((name) => ({ urls: [name] }));

    const created: Job[] = [];
    for (const { urls: names, groupName } of groups) {
      const id = crypto.randomUUID();
      const stagingRun = crypto.randomUUID().slice(0, 8);
      const runDir = path.join(this.config.stagingDir, id, stagingRun);
      await fs.mkdir(runDir, { recursive: true });
      for (const name of names) await fs.rename(byName.get(name)!.path, path.join(runDir, name));
      if (settings.archivePassword) this.livePasswords.set(id, settings.archivePassword);
      created.push({
        id,
        url: `upload:${encodeURIComponent(groupName ?? names[0])}`,
        partUrls:
          names.length > 1 ? names.map((name) => `upload:${encodeURIComponent(name)}`) : undefined,
        origin: 'upload',
        ...destination,
        destinationRemote: `${this.config.rcloneRoot}/${relativeDir}`,
        resolvedFilename: groupName ?? names[0],
        resolverName: 'Your device',
        ...jobFieldsOf(settings),
        headers: [],
        status: 'queued',
        phaseLabel: 'Queued',
        progress: defaultProgress(),
        logs: [`[${now}] Received ${names.length} file(s) -> ${this.config.rcloneRoot}/${relativeDir}`],
        stagingRun,
        downloadComplete: true,
        createdAt: now,
      });
    }
    this.jobs = trimJobHistory([...created.slice().reverse(), ...this.jobs]);
    await this.store.save(this.jobs);
    this.emit('jobs-changed', this.listJobs());
    this.pumpQueue();
    return created.map(redactJobForOutput);
  }

  private findDuplicate(url: string): DuplicateMatch | undefined {
    const active = this.jobs.find(
      (job) =>
        isUnfinishedStatus(job.status) &&
        (job.url === url ||
          job.partUrls?.includes(url) ||
          Object.values(job.sources ?? {}).some((source) => source.url === url)),
    );
    if (active) {
      return {
        url,
        state: 'active',
        filename: active.resolvedFilename ?? url,
        destination: active.destinationRemote,
      };
    }
    return this.history?.findCompleted(url);
  }

  async cancelJob(id: string): Promise<Job> {
    const job = this.findJobInternal(id);
    if (!job) throw new Error('Job not found');

    if (job.status === 'queued' || job.status === 'paused') {
      job.stoppedAt ??= 'queued';
      job.status = 'cancelled';
      job.phaseLabel = 'Cancelled';
      job.priority = undefined;
      job.finishedAt = new Date().toISOString();
      this.liveHeaders.delete(id);
      this.livePasswords.delete(id);
      this.pausedIds.delete(id);
      await this.discardStaging(job);
      this.appendLog(job, 'Cancelled before completion');
      await this.store.save(this.jobs);
      this.emitJob(job, true);
      return redactJobForOutput(job);
    }

    const controller = this.activeControllers.get(id);
    if (controller) {
      this.pausedIds.delete(id);
      this.heldIds.delete(id);
      this.appendLog(job, 'Cancellation requested...');
      controller.abort();
      this.emitJob(job, true);
      return redactJobForOutput(job);
    }

    throw new Error(`Cannot cancel job in state "${job.status}"`);
  }

  async pauseJob(id: string): Promise<Job> {
    const job = this.findJobInternal(id);
    if (!job) throw new Error('Job not found');

    if (job.status === 'queued') {
      job.status = 'paused';
      job.phaseLabel = 'Paused';
      this.appendLog(job, 'Paused while queued');
      await this.store.save(this.jobs);
      this.emitJob(job, true);
      return redactJobForOutput(job);
    }

    const controller = this.activeControllers.get(id);
    if (controller && job.mode === 'staged' && job.status === 'downloading') {
      this.pausedIds.add(id);
      this.appendLog(job, 'Pause requested...');
      controller.abort();
      this.emitJob(job, true);
      return redactJobForOutput(job);
    }

    throw new Error(`Cannot pause job in state "${job.status}" (${job.mode} mode)`);
  }

  async resumeJob(id: string): Promise<Job> {
    const job = this.findJobInternal(id);
    if (!job) throw new Error('Job not found');
    if (this.activeControllers.has(id)) {
      throw new Error('Job is still pausing');
    }
    if (job.status !== 'paused') {
      throw new Error('Only paused jobs can be resumed');
    }
    await this.assertRunnable(job);

    job.status = 'queued';
    job.phaseLabel = 'Queued';
    this.appendLog(job, 'Resuming job...');
    await this.store.save(this.jobs);
    this.emitJob(job, true);
    this.pumpQueue();

    return redactJobForOutput(job);
  }

  async prioritizeJob(id: string): Promise<Job> {
    const job = this.findJobInternal(id);
    if (!job) throw new Error('Job not found');
    if (job.status !== 'queued') {
      throw new Error('Only queued jobs can be prioritized');
    }

    job.priority = this.prioritySeq++;
    if (job.notBefore) {
      job.notBefore = undefined;
      job.phaseLabel = 'Queued';
    }
    this.appendLog(job, 'Moved to front of queue');
    await this.store.save(this.jobs);
    this.emit('jobs-changed', this.listJobs());
    this.pumpQueue();
    return redactJobForOutput(job);
  }

  async retryAllFailed(): Promise<number> {
    const targets = this.jobs.filter(
      (j) => j.status === 'failed' && !this.activeControllers.has(j.id),
    );
    let retried = 0;

    for (const job of targets) {
      try {
        await this.requeue(job);
      } catch {
        continue;
      }
      this.appendLog(job, 'Retrying job (bulk retry)...');
      retried += 1;
    }

    if (retried > 0) {
      await this.store.save(this.jobs);
      this.emit('jobs-changed', this.listJobs());
      this.pumpQueue();
    }

    return retried;
  }

  async cancelAllActive(): Promise<number> {
    let cancelled = 0;
    const now = new Date().toISOString();

    for (const job of this.jobs) {
      if (job.status === 'queued' || job.status === 'paused') {
        job.stoppedAt ??= 'queued';
        job.status = 'cancelled';
        job.phaseLabel = 'Cancelled';
        job.priority = undefined;
        job.finishedAt = now;
        this.liveHeaders.delete(job.id);
        this.livePasswords.delete(job.id);
        this.pausedIds.delete(job.id);
        await this.discardStaging(job);
        this.appendLog(job, 'Cancelled (bulk cancel)');
        cancelled += 1;
        continue;
      }

      const controller = this.activeControllers.get(job.id);
      if (controller) {
        this.pausedIds.delete(job.id);
        this.heldIds.delete(job.id);
        this.appendLog(job, 'Cancellation requested (bulk cancel)...');
        controller.abort();
        cancelled += 1;
      }
    }

    if (cancelled > 0) {
      await this.store.save(this.jobs);
      this.emit('jobs-changed', this.listJobs());
    }

    return cancelled;
  }

  /** Changes nothing when the job cannot run, so the kept files survive a refusal. */
  private async requeue(job: Job, fix: RetryFix = {}): Promise<void> {
    const isUseless =
      job.origin !== 'upload' && FETCH_AGAIN_CODES.has(job.errorInfo?.code ?? '');
    if (fix.downloadAgain || (isUseless && !fix.keepArchive && !fix.acceptWarnings)) {
      await this.assertRunnable({ ...job, downloadComplete: undefined, uploadDir: undefined });
      await this.discardStaging(job);
    } else {
      await this.assertRunnable(job);
    }
    job.status = 'queued';
    job.phaseLabel = 'Queued';
    job.error = undefined;
    job.errorInfo = undefined;
    job.keptUntil = undefined;
    job.autoRetries = undefined;
    job.startedAt = undefined;
    job.finishedAt = undefined;
    job.progress = defaultProgress();
  }

  private applyFix(job: Job, fix: RetryFix): void {
    const password = sanitizeArchivePassword(fix.archivePassword);
    if (password) {
      this.livePasswords.set(job.id, password);
      job.hasArchivePassword = true;
    }
    if (fix.conflictPolicy) job.conflictPolicy = parseConflictPolicy(fix.conflictPolicy);
    if (fix.keepArchive) {
      job.autoExtract = false;
      job.hasArchivePassword = undefined;
      this.livePasswords.delete(job.id);
    }
    if (fix.acceptWarnings) job.acceptWarnings = true;
    if (fix.removePrograms) job.removePrograms = true;
  }

  async retryJob(id: string, fix: RetryFix = {}): Promise<Job> {
    const job = this.findJobInternal(id);
    if (!job) throw new Error('Job not found');
    if (this.activeControllers.has(id)) {
      throw new Error('Job is still running or cleaning up');
    }
    if (job.status !== 'failed' && job.status !== 'cancelled') {
      throw new Error('Only failed or cancelled jobs can be retried');
    }
    this.applyFix(job, fix);
    await this.requeue(job, fix);
    job.uploadedPath = undefined;
    this.appendLog(job, 'Retrying job...');
    await this.store.save(this.jobs);
    this.emitJob(job, true);
    this.pumpQueue();

    return redactJobForOutput(job);
  }

  private async removeJobStagingDirs(jobId: string): Promise<void> {
    const safeId = path.basename(jobId);
    if (!safeId || safeId === '.' || safeId === '..') return;
    const stagingRoot = path.resolve(this.config.stagingDir);
    const jobRootDir = path.resolve(stagingRoot, safeId);
    if (!jobRootDir.startsWith(stagingRoot + path.sep)) return;
    await fs.rm(jobRootDir, { recursive: true, force: true }).catch(() => {});
  }

  async deleteJob(id: string): Promise<void> {
    const job = this.findJobInternal(id);
    if (!job) throw new Error('Job not found');
    if (this.activeControllers.has(id) || job.status === 'queued' || job.status === 'paused') {
      throw new Error('Cancel the active, paused, or queued job before deleting it');
    }
    await this.moveToTrash([job]);
  }

  /** Removed jobs stay restorable for a minute, which is what the Undo button uses. */
  private async moveToTrash(removed: Job[]): Promise<void> {
    const ids = new Set(removed.map((job) => job.id));
    this.jobs = this.jobs.filter((job) => !ids.has(job.id));
    for (const job of removed) {
      this.trash.set(job.id, job);
      const timer = setTimeout(() => {
        this.trash.delete(job.id);
        if (this.jobs.some((j) => j.id === job.id)) return;
        this.liveHeaders.delete(job.id);
        this.livePasswords.delete(job.id);
      }, TRASH_TTL_MS);
      timer.unref();
    }
    await Promise.all(removed.map((job) => this.discardStaging(job)));
    await this.store.save(this.jobs);
    this.emit('jobs-changed', this.listJobs());
  }

  async restoreJobs(ids: string[]): Promise<number> {
    const restored = ids.flatMap((id) => this.trash.get(id) ?? []);
    if (restored.length === 0) return 0;
    for (const job of restored) this.trash.delete(job.id);
    this.jobs = trimJobHistory(
      [...this.jobs, ...restored].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
    await this.store.save(this.jobs);
    this.emit('jobs-changed', this.listJobs());
    return restored.length;
  }

  async clearFinished(): Promise<string[]> {
    const keepJob = (j: Job) => isUnfinishedStatus(j.status) || this.activeControllers.has(j.id);
    const removedJobs = this.jobs.filter((j) => !keepJob(j));
    if (removedJobs.length > 0) await this.moveToTrash(removedJobs);
    return removedJobs.map((job) => job.id);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    clearTimeout(this.wakeTimer);
    this.linkChecker.stop();
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    if (this.activeRuns.size > 0) {
      const timeoutMs = 8000;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled(Array.from(this.activeRuns)),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    await this.notifications.flush();
    await this.store.save(this.jobs);
    this.store.close();
    this.history?.close();
    this.settings?.close();
    this.traffic?.close();
  }

  private get maxUploads(): number {
    return this.config.maxConcurrentUploads ?? DEFAULT_MAX_CONCURRENT_UPLOADS;
  }

  private canStartDownload(): boolean {
    if (this.hold) return false;
    const downloading = this.activeControllers.size - this.uploadPhaseIds.size;
    // Finished downloads waiting to upload still use disk, so stop when they pile up.
    return (
      downloading < this.config.maxConcurrentJobs && this.uploadWaiters.length < this.maxUploads
    );
  }

  /** Frees the job's download slot, then waits for an upload slot. Returns the release function. */
  private async acquireUploadSlot(job: Job, signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) throw new Error('Cancelled');
    this.uploadPhaseIds.add(job.id);
    if (this.uploadsRunning >= this.maxUploads) {
      job.phaseLabel = 'Waiting for an upload slot';
      this.emitJob(job, true);
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal.removeEventListener('abort', cancel);
          resolve();
        };
        const cancel = () => {
          this.uploadWaiters.splice(this.uploadWaiters.indexOf(start), 1);
          reject(new Error('Cancelled'));
        };
        this.uploadWaiters.push(start);
        signal.addEventListener('abort', cancel, { once: true });
        this.pumpQueue();
      });
    } else {
      this.uploadsRunning += 1;
      this.pumpQueue();
    }
    return () => {
      const next = this.uploadWaiters.shift();
      if (next) next();
      else this.uploadsRunning -= 1;
    };
  }

  private canAutoRetry(job: Job, error: string): boolean {
    return (
      (job.autoRetries ?? 0) < (this.config.autoRetryLimit ?? 0) &&
      describeJobError(error).retryable
    );
  }

  private async scheduleAutoRetry(job: Job, error: string): Promise<void> {
    const limit = this.config.autoRetryLimit ?? 0;
    const delays = this.config.autoRetryDelaysMs ?? AUTO_RETRY_DELAYS_MS;
    const attempt = (job.autoRetries ?? 0) + 1;
    const delayMs = delays[Math.min(attempt, delays.length) - 1];
    const info = describeJobError(error);

    // A damaged file must be fetched again; anything else continues from the partial download.
    if (info.code === 'checksum') await this.discardStaging(job);
    job.autoRetries = attempt;
    job.notBefore = new Date(Date.now() + delayMs).toISOString();
    job.status = 'queued';
    job.phaseLabel = `${info.title}. Retry ${attempt} of ${limit}`;
    job.progress = { ...job.progress, speedBytesPerSec: 0, etaSeconds: null };
    this.appendLog(job, `ERROR: ${error}`);
    this.appendLog(job, `Retry ${attempt} of ${limit} in ${Math.round(delayMs / 1000)}s`);
  }

  /** `now` is the time `pumpQueue` used, so a job due in between is not missed by both. */
  private scheduleNextWake(now: number): void {
    clearTimeout(this.wakeTimer);
    // Jobs that are already due start when a slot frees up, not on a timer.
    const times = this.jobs
      .filter((job) => job.status === 'queued' && job.notBefore)
      .map((job) => Date.parse(job.notBefore!))
      .filter((time) => time > now);
    if (times.length === 0) return;
    const delay = Math.min(Math.max(Math.min(...times) - Date.now(), 0), MAX_TIMER_MS);
    this.wakeTimer = setTimeout(() => this.pumpQueue(), delay);
    this.wakeTimer.unref();
  }

  private pumpQueue(): void {
    if (this.shuttingDown) return;
    const now = Date.now();
    while (this.canStartDownload()) {
      // Pick highest-priority queued job first, breaking ties FIFO (oldest queued first).
      const queued = [...this.jobs]
        .reverse()
        .filter(
          (j) =>
            j.status === 'queued' &&
            !this.activeControllers.has(j.id) &&
            (!j.notBefore || Date.parse(j.notBefore) <= now),
        );
      queued.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
      const next = queued[0];
      if (!next) break;
      const controller = new AbortController();
      this.activeControllers.set(next.id, controller);
      next.priority = undefined;
      next.notBefore = undefined;
      next.status = next.mode === 'direct' ? 'uploading' : 'downloading';
      next.phaseLabel = 'Starting';
      next.stoppedAt = undefined;
      if (next.linkCheck) next.linkCheck.problem = undefined;
      this.emitJob(next, true);
      const runPromise = this.runJob(next, controller).finally(() => {
        this.activeRuns.delete(runPromise);
      });
      this.activeRuns.add(runPromise);
    }
    this.scheduleNextWake(now);
  }

  private appendLog(job: Job, message: string): void {
    const stamp = new Date().toISOString().slice(11, 19);
    job.logs.push(`[${stamp}] ${message}`);
    if (job.logs.length > 100) {
      job.logs = job.logs.slice(-100);
    }
  }

  private emitJob(job: Job, force = false): void {
    const now = Date.now();
    const prev = this.lastEmitAt.get(job.id) ?? 0;
    if (!force && now - prev < 400) return;
    this.lastEmitAt.set(job.id, now);
    this.emit('job-update', redactJobForOutput(job));
  }

  private getExecutionHeaders(job: Job): CustomHeader[] {
    return this.liveHeaders.get(job.id) ?? job.headers.filter((h) => h.value !== REDACTED_VALUE);
  }

  private async runJob(job: Job, controller?: AbortController): Promise<void> {
    const activeController = controller ?? this.activeControllers.get(job.id) ?? new AbortController();
    this.activeControllers.set(job.id, activeController);
    job.stagingRun ??= crypto.randomUUID().slice(0, 8);
    const jobStagingDir = path.join(this.config.stagingDir, job.id, path.basename(job.stagingRun));

    let outcome:
      | { status: 'completed' }
      | { status: 'paused' }
      | { status: 'cancelled' }
      | { status: 'interrupted' }
      | { status: 'retrying'; error: string }
      | { status: 'failed'; error: string } = { status: 'failed', error: 'Transfer failed' };

    try {
      if (activeController.signal.aborted) {
        throw new Error('Cancelled');
      }
      if (!job.startedAt) {
        job.startedAt = new Date().toISOString();
      }

      if (job.mode === 'direct') {
        await this.executeDirectStream(job, activeController.signal);
      } else {
        await this.executeStagedTransfer(job, jobStagingDir, activeController.signal);
      }

      if (job.autoRefreshJellyfin) {
        const relDir = [job.folder, job.subfolder].filter(Boolean).join('/');
        const refresh = await refreshMediaTargets(this.config, {
          remoteRelativeDir: relDir,
          filename: job.resolvedFilename,
          destinationRemote: job.destinationRemote,
        });
        for (const msg of refresh.messages) {
          this.appendLog(job, msg);
        }
      }

      outcome = { status: 'completed' };
    } catch (err) {
      const msg = (err as Error).message || 'Transfer failed';
      if (this.pausedIds.has(job.id)) {
        outcome = { status: 'paused' };
      } else if (this.shuttingDown || this.heldIds.has(job.id)) {
        outcome = { status: 'interrupted' };
      } else if (activeController.signal.aborted || msg === 'Cancelled') {
        outcome = { status: 'cancelled' };
      } else {
        outcome = { status: this.canAutoRetry(job, msg) ? 'retrying' : 'failed', error: msg };
      }
    } finally {
      this.pausedIds.delete(job.id);
      const isHeld = this.heldIds.delete(job.id);
      job.stoppedAt = outcome.status === 'completed' ? undefined : job.status;

      if (outcome.status === 'paused') {
        job.status = 'paused';
        job.phaseLabel = 'Paused';
        job.progress = {
          ...job.progress,
          speedBytesPerSec: 0,
          etaSeconds: null,
        };
        this.appendLog(job, 'Job paused (staging preserved for resume)');
      } else if (outcome.status === 'interrupted') {
        job.status = 'queued';
        job.phaseLabel = 'Queued';
        job.stoppedAt = undefined;
        job.progress = { ...job.progress, speedBytesPerSec: 0, etaSeconds: null };
        this.appendLog(
          job,
          isHeld
            ? 'Stopped with the queue; the download continues where it left off'
            : 'Server is shutting down; this job continues after the restart',
        );
      } else if (outcome.status === 'retrying') {
        await this.scheduleAutoRetry(job, outcome.error);
      } else {
        const hasFilesToKeep = job.downloadComplete || job.uploadDir !== undefined;
        if (outcome.status === 'failed' && hasFilesToKeep) {
          job.keptUntil = new Date(Date.now() + KEEP_FAILED_FILES_MS).toISOString();
        } else {
          await this.discardStaging(job);
        }

        if (outcome.status === 'completed') {
          job.status = 'completed';
          job.phaseLabel = 'Completed';
          job.progress = {
            ...job.progress,
            percent: 100,
            speedBytesPerSec: 0,
            etaSeconds: 0,
          };
          job.finishedAt = new Date().toISOString();
          job.autoRetries = undefined;
          this.recordInHistory(job);
          this.emit('queue-state', this.getState());
          this.liveHeaders.delete(job.id);
          this.livePasswords.delete(job.id);
          this.appendLog(job, `Completed -> ${job.destinationRemote}`);
        } else if (outcome.status === 'cancelled') {
          job.status = 'cancelled';
          job.phaseLabel = 'Cancelled';
          job.error = undefined;
          job.errorInfo = undefined;
          job.finishedAt = new Date().toISOString();
          this.liveHeaders.delete(job.id);
          this.livePasswords.delete(job.id);
          this.appendLog(job, 'Job cancelled');
        } else {
          job.status = 'failed';
          job.phaseLabel = 'Failed';
          job.error = outcome.error;
          job.errorInfo = describeJobError(outcome.error);
          job.finishedAt = new Date().toISOString();
          this.appendLog(job, `ERROR: ${outcome.error}`);
        }
      }

      this.activeControllers.delete(job.id);
      this.uploadPhaseIds.delete(job.id);
      this.lastEmitAt.delete(job.id);
      const before = this.jobs;
      this.jobs = trimJobHistory(before);
      const dropped = before.filter((old) => old.keptUntil && !this.jobs.includes(old));
      for (const old of dropped) await this.discardStaging(old);
      await this.store.save(this.jobs);
      this.emitJob(job, true);
      if (this.jobs.length !== before.length) {
        this.emit('jobs-changed', this.listJobs());
      }
      if (outcome.status === 'completed' || outcome.status === 'failed') {
        this.notifications.add({ kind: outcome.status, job: { ...job } });
      }
      this.pumpQueue();
    }
  }

  private async resolveJobUrl(
    job: Job,
    url: string,
    signal: AbortSignal,
  ): Promise<{ requestedUrl: string; items: ResolvedTarget[] }> {
    const ctx: ResolverContext = {
      headers: this.getExecutionHeaders(job),
      signal,
      proxyUrl: this.config.downloadProxy,
      onLog: (line) => {
        this.appendLog(job, line);
        this.emitJob(job);
      },
    };

    const source = job.sources?.[url];
    if (
      source &&
      this.resolverRegistry.isHosterUrl(source.url) &&
      !this.resolverRegistry.isHosterUrl(url)
    ) {
      const { items } = await this.resolverRegistry.resolveUrl(source.url, ctx);
      const match =
        items.find((item) => item.downloadUrl === url) ??
        items.find((item) => source.name && item.filename === source.name) ??
        (items.length === 1 ? items[0] : undefined);
      if (!match) {
        throw new Error(`"${source.name ?? url}" is no longer available at ${source.url}`);
      }
      return { requestedUrl: source.url, items: [match] };
    }

    const { items } = await this.resolverRegistry.resolveUrl(url, ctx);
    return { requestedUrl: url, items };
  }

  /** Turns a folder job into one job per file: this job takes the first, the rest queue behind it. */
  private expandFolderJob(job: Job, folderUrl: string, items: ResolvedTarget[]): void {
    const kept = items.slice(0, MAX_EXPANDED_ITEMS);
    if (kept.length < items.length) {
      this.appendLog(job, `Folder has ${items.length} files; queueing the first ${kept.length}`);
    }
    const byUrl = new Map(kept.map((item) => [item.downloadUrl, item]));
    const names = new Map(kept.map((item) => [item.downloadUrl, item.filename ?? '']));
    const urls = [...byUrl.keys()];
    const groups: MultipartGroup[] = job.autoExtract
      ? groupMultipartUrls(urls, names)
      : urls.map((url) => ({ urls: [url] }));

    const fieldsFor = (group: MultipartGroup): Partial<Job> => ({
      url: group.urls[0],
      partUrls: group.urls.length > 1 ? group.urls : undefined,
      sources: Object.fromEntries(
        group.urls.map((url) => [url, { url: folderUrl, name: byUrl.get(url)?.filename }]),
      ),
      customFilename: undefined,
      resolvedFilename:
        group.groupName ?? (names.get(group.urls[0]) || guessNameFromUrl(group.urls[0])),
    });

    const [first, ...rest] = groups;
    const siblings = rest.map((group): Job => {
      const id = crypto.randomUUID();
      const headers = this.liveHeaders.get(job.id);
      const password = this.livePasswords.get(job.id);
      if (headers) this.liveHeaders.set(id, headers);
      if (password) this.livePasswords.set(id, password);
      return {
        ...job,
        ...fieldsFor(group),
        id,
        status: 'queued',
        phaseLabel: 'Queued',
        progress: defaultProgress(),
        logs: [`[${new Date().toISOString()}] Queued from folder ${folderUrl}`],
        startedAt: undefined,
        stagingRun: undefined,
        checksum: undefined,
        linkCheck: { sizeBytes: totalSizeOf(group.urls.map((url) => byUrl.get(url))) },
      };
    });

    if (job.customFilename) {
      this.appendLog(job, 'Custom filename ignored because the link is a folder');
    }
    if (job.checksum) {
      this.appendLog(job, 'Checksum ignored because the link is a folder');
      job.checksum = undefined;
    }
    Object.assign(job, fieldsFor(first));
    job.linkCheck = { sizeBytes: totalSizeOf(first.urls.map((url) => byUrl.get(url))) };
    this.appendLog(job, `Folder expanded into ${groups.length} transfer(s)`);
    this.jobs.splice(this.jobs.indexOf(job), 0, ...siblings.reverse());
    this.emit('jobs-changed', this.listJobs());
    this.pumpQueue();
  }

  private async executeDirectStream(job: Job, signal: AbortSignal): Promise<void> {
    job.status = 'resolving';
    job.phaseLabel = 'Resolving link...';
    this.emitJob(job, true);

    const executionHeaders = this.getExecutionHeaders(job);
    const resolved = await this.resolveJobUrl(job, job.url, signal);
    const target = resolved.items[0];
    if (resolved.items.length > 1) {
      this.expandFolderJob(job, job.url, resolved.items);
    }
    job.resolverName = target.hoster;
    if (target.engine === 'yt-dlp') {
      throw new Error('Video/audio platform downloads via yt-dlp require Staged mode');
    }
    if (!job.customFilename && target.filename) {
      job.resolvedFilename = target.filename;
    }

    job.status = 'uploading';
    job.phaseLabel = 'Direct streaming to Drive';
    if (this.config.downloadProxy) {
      this.appendLog(job, `Using proxy: ${redactProxyUrl(this.config.downloadProxy)}`);
    }
    this.appendLog(job, `Starting rclone copyurl -> ${job.destinationRemote}`);
    this.emitJob(job, true);

    await this.assertNotInDrive(job, job.customFilename || target.filename);
    const startedAt = Date.now();
    const countDown = this.getTraffic().follow('down');
    const countUp = this.getTraffic().follow('up');
    await runRcloneCopyUrl(
      this.config,
      {
        url: target.downloadUrl,
        destRemoteDir: job.destinationRemote,
        customFilename: job.customFilename || target.filename,
        conflictPolicy: job.conflictPolicy,
        headers: headersForTarget(resolved.requestedUrl, target, executionHeaders),
        proxyUrl: this.config.downloadProxy,
        tuning: await this.tuneUpload(1),
      },
      {
        signal,
        onProgress: (progress, activeName) => {
          job.progress = progress;
          countDown(progress.bytesDone);
          countUp(progress.bytesDone);
          if (activeName) {
            job.resolvedFilename = activeName;
          }
          this.emitJob(job);
        },
        onLog: (line) => {
          this.appendLog(job, line);
          this.emitJob(job);
        },
      },
    );
    job.downloadMs = Date.now() - startedAt;
    job.sizeBytes = job.progress.bytesTotal;
    job.uploadedPath = job.resolvedFilename;
  }

  /** With the skip policy, find out before the download instead of after it. */
  private async assertNotInDrive(job: Job, filename: string | undefined): Promise<void> {
    if (!filename || (job.conflictPolicy ?? 'skip') !== 'skip') return;
    const existing = await listRemoteFileNames(this.config, job.destinationRemote);
    if (existing.has(filename)) {
      throw new Error(`"${filename}" already exists at ${job.destinationRemote}`);
    }
  }

  private async executeStagedTransfer(
    job: Job,
    jobStagingDir: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) {
      throw new Error('Cancelled');
    }

    const disk = await this.freeDiskSpace(this.config.minFreeDiskBytes);
    if (signal.aborted) {
      throw new Error('Cancelled');
    }
    if (disk.freeBytes < this.config.minFreeDiskBytes) {
      const freeGb = (disk.freeBytes / GIB).toFixed(1);
      const minGb = (this.config.minFreeDiskBytes / GIB).toFixed(0);
      throw new Error(
        `Insufficient VPS disk space (${freeGb} GB free; minimum ${minGb} GB required)`,
      );
    }

    if (job.uploadDir !== undefined) {
      const readyDir = path.join(jobStagingDir, path.basename(job.uploadDir));
      if ((await listRemainingFiles(readyDir)).length > 0) {
        this.appendLog(job, 'Files are already downloaded; continuing with the upload');
        await this.checkRenameAndUpload(job, readyDir, signal);
        return;
      }
      job.uploadDir = undefined;
      job.prepared = undefined;
    }

    await fs.mkdir(jobStagingDir, { recursive: true });
    await fs.rm(path.join(jobStagingDir, 'extracted'), { recursive: true, force: true }).catch(() => {});
    if (signal.aborted) {
      throw new Error('Cancelled');
    }

    const listDownloads = async () =>
      (await fs.readdir(jobStagingDir)).filter((name) => !name.endsWith('.aria2'));
    if (job.downloadComplete && (await listDownloads()).length > 0) {
      this.appendLog(job, 'Files are already on the server; skipping the download');
    } else {
      if (job.origin === 'upload') throw new Error(LOST_UPLOAD_MESSAGE);
      job.downloadComplete = undefined;
      await this.downloadToStaging(job, jobStagingDir, signal);
      job.downloadComplete = true;
      await this.store.save(this.jobs);
    }

    const isMultiPart = (job.partUrls?.length ?? 0) > 1;
    const downloadedEntries = await listDownloads();
    if (downloadedEntries.length === 0) {
      throw new Error('aria2c finished but no file was found in staging directory');
    }

    let downloadedBytes = 0;
    let largest = { name: downloadedEntries[0], size: -1 };
    for (const file of downloadedEntries) {
      const st = await fs.stat(path.join(jobStagingDir, file));
      if (!st.isFile()) continue;
      downloadedBytes += st.size;
      if (st.size > largest.size) largest = { name: file, size: st.size };
    }
    job.sizeBytes = downloadedBytes;

    const entryArchive = job.autoExtract ? pickEntryArchiveFile(downloadedEntries) : null;
    if (!isMultiPart) {
      job.resolvedFilename = largest.name;
    }
    let uploadSourceDir = jobStagingDir;

    if (job.autoExtract && entryArchive && (downloadedEntries.length === 1 || isMultiPart)) {
      const archivePath = path.join(jobStagingDir, entryArchive);
      const extractDir = path.join(jobStagingDir, 'extracted');
      const postDownloadDisk = await this.getDiskStatus();

      job.status = 'extracting';
      job.phaseLabel = isMultiPart
        ? `Extracting ${downloadedEntries.length}-part archive (${entryArchive})`
        : `Extracting ${entryArchive}`;
      job.progress = {
        percent: 0,
        bytesDone: 0,
        bytesTotal: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
      };
      this.appendLog(
        job,
        isMultiPart
          ? `Extracting ${downloadedEntries.length}-part archive starting at: ${entryArchive}`
          : `Extracting archive: ${entryArchive}`,
      );
      this.emitJob(job, true);

      await extractArchive(
        archivePath,
        extractDir,
        signal,
        (line) => {
          this.appendLog(job, `[extract] ${line}`);
          this.emitJob(job);
        },
        {
          maxExtractBytes: this.config.maxExtractBytes,
          freeDiskBytes: postDownloadDisk.freeBytes,
          minFreeDiskBytes: this.config.minFreeDiskBytes,
          totalArchiveSizeBytes: downloadedBytes,
          isMultiPart,
          password: this.livePasswords.get(job.id),
        },
      );

      const extractedItems = await fs.readdir(extractDir);
      if (extractedItems.length === 0) {
        throw new Error('Archive extracted cleanly but contained no files');
      }

      this.appendLog(job, `Extracted ${extractedItems.length} top-level item(s)`);
      uploadSourceDir = extractDir;
    }

    job.uploadDir = path.relative(jobStagingDir, uploadSourceDir);
    await this.store.save(this.jobs);
    if (uploadSourceDir !== jobStagingDir) {
      await Promise.all(
        downloadedEntries.map((file) => fs.unlink(path.join(jobStagingDir, file)).catch(() => {})),
      );
    }
    await this.checkRenameAndUpload(job, uploadSourceDir, signal);
  }

  private async checkRenameAndUpload(job: Job, dir: string, signal: AbortSignal): Promise<void> {
    if (!job.prepared) {
      await this.checkPrograms(job, dir);
      if (!job.acceptWarnings) {
        job.phaseLabel = 'Checking the files';
        this.emitJob(job, true);
        await assertPlayableVideos(dir, signal);
      }
      if (job.renameMedia) await this.renameMediaFiles(job, dir);
      job.prepared = true;
      await this.store.save(this.jobs);
    }
    await this.uploadStagedFiles(job, dir, signal);
  }

  private async checkPrograms(job: Job, dir: string): Promise<void> {
    if (job.acceptWarnings && !job.removePrograms) return;
    const programs = await findRiskyFiles(dir, {
      names: [job.resolvedFilename ?? ''],
      expectsMedia: job.renameMedia,
    });
    if (programs.length === 0) return;
    if (!job.removePrograms) {
      const listed = programs.slice(0, 5).join(', ');
      const more = programs.length > 5 ? ` and ${programs.length - 5} more` : '';
      throw new Error(`Programs found in this download: ${listed}${more}`);
    }
    for (const file of programs) await fs.rm(path.join(dir, file), { force: true });
    this.appendLog(job, `Left out ${programs.length} program(s): ${programs.join(', ')}`);
    if ((await listRemainingFiles(dir)).length === 0) {
      throw new Error('Nothing was left to upload after removing the programs');
    }
  }

  private async countDownload(stagingDir: string): Promise<(bytesDone: number) => void> {
    const isResumed = (await fs.readdir(stagingDir)).some((name) => PARTIAL_FILE.test(name));
    return this.getTraffic().follow('down', isResumed);
  }

  private async tuneUpload(files: number): Promise<UploadTuning> {
    return planUpload(await readAvailableMemory(), { files, maxUploads: this.maxUploads });
  }

  private async downloadToStaging(
    job: Job,
    jobStagingDir: string,
    signal: AbortSignal,
  ): Promise<void> {
    const executionHeaders = this.getExecutionHeaders(job);
    let firstResolved: Awaited<ReturnType<typeof this.resolveJobUrl>> | undefined;
    if (!job.partUrls) {
      job.status = 'resolving';
      job.phaseLabel = 'Resolving link...';
      this.emitJob(job, true);
      firstResolved = await this.resolveJobUrl(job, job.url, signal);
      if (firstResolved.items.length > 1) {
        this.expandFolderJob(job, job.url, firstResolved.items);
      }
    }
    const urlsToDownload = job.partUrls && job.partUrls.length > 1 ? job.partUrls : [job.url];
    const isMultiPart = urlsToDownload.length > 1;

    if (this.config.downloadProxy) {
      this.appendLog(job, `Using proxy: ${redactProxyUrl(this.config.downloadProxy)}`);
    }

    const downloadStartedAt = Date.now();
    for (let i = 0; i < urlsToDownload.length; i += 1) {
      job.status = 'resolving';
      job.phaseLabel = isMultiPart
        ? `Resolving part ${i + 1}/${urlsToDownload.length}...`
        : 'Resolving link...';
      this.emitJob(job, true);

      const resolved =
        !isMultiPart && firstResolved
          ? firstResolved
          : await this.resolveJobUrl(job, urlsToDownload[i], signal);
      const target = resolved.items[0];
      job.resolverName = target.hoster;
      if (!isMultiPart && !job.customFilename && target.filename) {
        job.resolvedFilename = target.filename;
      }

      const partFilename = isMultiPart ? target.filename : job.customFilename || target.filename;
      const willExtract = job.autoExtract && detectArchiveFormat(partFilename ?? '') !== null;
      const nameIsFinal = !willExtract && !job.renameMedia && target.engine !== 'yt-dlp';
      if (!isMultiPart && nameIsFinal) {
        await this.assertNotInDrive(job, partFilename);
      }

      const partHeaders = headersForTarget(resolved.requestedUrl, target, executionHeaders);

      if (target.engine === 'yt-dlp') {
        job.status = 'downloading';
        job.phaseLabel = isMultiPart
          ? `Downloading part ${i + 1}/${urlsToDownload.length} (yt-dlp)`
          : 'Downloading media (yt-dlp)';
        job.progress = defaultProgress();
        this.appendLog(job, `Starting yt-dlp download (${job.ytDlpFormat ?? 'best-mp4'})...`);
        this.emitJob(job, true);

        await this.runYtDlp(job, target.downloadUrl, partHeaders, jobStagingDir, signal, partFilename);
      } else {
        job.status = 'downloading';
        job.phaseLabel = isMultiPart
          ? `Downloading part ${i + 1}/${urlsToDownload.length} (aria2c 16x)`
          : 'Downloading to VPS (aria2c 16x)';
        job.progress = defaultProgress();
        this.appendLog(
          job,
          isMultiPart
            ? `Starting aria2c download for part ${i + 1}/${urlsToDownload.length}...`
            : 'Starting aria2c multi-connection download...',
        );
        this.emitJob(job, true);

        const count = await this.countDownload(jobStagingDir);
        await this.runAria2c(
          job,
          target.downloadUrl,
          partHeaders,
          jobStagingDir,
          signal,
          partFilename,
          count,
        );
        const filePath = path.join(jobStagingDir, partFilename ?? job.resolvedFilename ?? '');
        // Small files can finish before aria2c reports any progress.
        count((await fs.stat(filePath).catch(() => null))?.size ?? 0);
        await this.verifyDownload(job, target, filePath, signal);
        if (!job.acceptWarnings) {
          job.downloadComplete = !isMultiPart;
          await assertRealFile(filePath);
        }
      }
    }

    job.downloadMs = (job.downloadMs ?? 0) + (Date.now() - downloadStartedAt);
  }

  /** The upload has already succeeded here, so a database error must not change the outcome. */
  private recordInHistory(job: Job): void {
    try {
      this.history?.record(job);
    } catch (err) {
      console.error('Failed to record the transfer in the history:', err);
    }
  }

  private async renameMediaFiles(job: Job, dir: string): Promise<void> {
    job.phaseLabel = 'Renaming for Jellyfin';
    this.emitJob(job, true);
    const renamed = await organizeMediaFiles(dir, {
      context: [job.resolvedFilename ?? ''],
      lookup: this.getMediaLookup(),
      createFolders: job.subfolder === '',
      onLog: (line) => this.appendLog(job, line),
    });
    if (renamed.length === 1) job.resolvedFilename = path.basename(renamed[0]);
  }

  getMediaLookup(): MediaLookup | undefined {
    if (!this.config.tmdbApiKey) return undefined;
    this.mediaLookup ??= createTmdbLookup(this.config.tmdbApiKey, {
      onError: (message) => console.warn(`TMDB lookup failed: ${message}`),
    });
    return this.mediaLookup;
  }

  private async verifyDownload(
    job: Job,
    target: ResolvedTarget,
    filePath: string,
    signal: AbortSignal,
  ): Promise<void> {
    const expected = job.checksum ?? target.checksum;
    if (!expected) return;
    job.phaseLabel = `Checking ${expected.algorithm}`;
    this.emitJob(job, true);
    await verifyChecksum(filePath, expected, signal);
    this.appendLog(job, `Checksum verified (${expected.algorithm} ${expected.value})`);
  }

  private async uploadStagedFiles(
    job: Job,
    uploadSourceDir: string,
    signal: AbortSignal,
  ): Promise<void> {
    job.status = 'uploading';
    job.progress = defaultProgress();
    const releaseUploadSlot = await this.acquireUploadSlot(job, signal);
    try {
      await this.moveToDrive(job, uploadSourceDir, signal);
    } finally {
      releaseUploadSlot();
    }
  }

  private async moveToDrive(
    job: Job,
    uploadSourceDir: string,
    signal: AbortSignal,
  ): Promise<void> {
    job.phaseLabel = 'Uploading to Google Drive';
    if (job.conflictPolicy === 'rename') {
      await resolveLocalCollisions(this.config, uploadSourceDir, job.destinationRemote, (line) =>
        this.appendLog(job, line),
      );
    }
    const files = await listRemainingFiles(uploadSourceDir);
    job.uploadedPath ??= describeUpload(files, job);
    const tuning = await this.tuneUpload(files.length);
    this.appendLog(
      job,
      `Running rclone move -> ${job.destinationRemote} (${tuning.chunkMib} MB chunks)`,
    );
    this.emitJob(job, true);
    const count = this.getTraffic().follow('up');
    const startedAt = Date.now();

    await runRcloneMove(
      this.config,
      {
        localDir: uploadSourceDir,
        destRemoteDir: job.destinationRemote,
        conflictPolicy: job.conflictPolicy,
        tuning,
      },
      {
        signal,
        onProgress: (progress) => {
          job.progress = progress;
          count(progress.bytesDone);
          this.emitJob(job);
        },
        onLog: (line) => {
          this.appendLog(job, line);
          this.emitJob(job);
        },
      },
    );

    await assertNoSkippedFiles(uploadSourceDir, job.destinationRemote);
    job.uploadMs = Date.now() - startedAt;
  }

  private async runYtDlp(
    job: Job,
    mediaUrl: string,
    headers: CustomHeader[],
    stagingDir: string,
    signal: AbortSignal,
    overrideFilename?: string,
  ): Promise<void> {
    const count = await this.countDownload(stagingDir);
    await runYtDlpDownload(
      {
        url: mediaUrl,
        outputDir: stagingDir,
        format: job.ytDlpFormat,
        options: job.ytDlpOptions,
        customFilename: overrideFilename ?? job.customFilename,
        proxyUrl: this.config.downloadProxy,
        headers,
      },
      {
        signal,
        onProgress: (progress) => {
          job.progress = progress;
          count(progress.bytesDone);
          this.emitJob(job);
        },
        onFilename: (filename) => {
          job.resolvedFilename = filename;
          this.emitJob(job, true);
        },
        onLog: (line) => {
          this.appendLog(job, line);
          this.emitJob(job);
        },
      },
    );
  }

  private runAria2c(
    job: Job,
    downloadUrl: string,
    headers: CustomHeader[],
    stagingDir: string,
    signal: AbortSignal,
    overrideFilename?: string,
    onBytes?: (bytesDone: number) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error('Cancelled'));
        return;
      }

      const args = buildAria2Args(
        {
          url: downloadUrl,
          customFilename: overrideFilename ?? job.customFilename,
          headers,
        },
        stagingDir,
        this.config.downloadProxy,
      );

      const child = spawn('aria2c', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const abortHandle = attachAbortKill(child, signal);
      let lastError = '';

      let buffer = '';
      const handleChunk = (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split(/[\r\n]+/);
        buffer = lines.pop() ?? '';

        for (const raw of lines) {
          const line = raw.trim();
          if (!line) continue;

          const progress = parseAria2ProgressLine(line);
          if (progress) {
            job.progress = progress;
            onBytes?.(progress.bytesDone);
            this.emitJob(job);
            continue;
          }

          const completeMatch = line.match(/Download complete:\s+(.+)$/);
          if (completeMatch) {
            job.resolvedFilename = path.basename(completeMatch[1].trim());
            this.appendLog(job, `Downloaded ${job.resolvedFilename}`);
            this.emitJob(job, true);
            continue;
          }

          const cause = parseAria2ErrorLine(line);
          if (cause) {
            lastError = cause;
            this.appendLog(job, `[aria2c] ${line}`);
            this.emitJob(job);
          }
        }
      };

      child.stdout.on('data', handleChunk);
      child.stderr.on('data', handleChunk);

      child.on('error', (err) => {
        abortHandle.cleanup();
        reject(err);
      });

      child.on('close', (code) => {
        abortHandle.cleanup();
        if (abortHandle.wasAborted() || signal.aborted) {
          reject(new Error('Cancelled'));
          return;
        }
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(lastError || `aria2c exited with code ${code ?? 'unknown'}`));
        }
      });
    });
  }
}
