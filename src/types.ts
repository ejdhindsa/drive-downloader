export type TransferMode = 'staged' | 'direct';

export type ConflictPolicy = 'skip' | 'overwrite' | 'rename';

export type YtDlpFormat =
  | 'best'
  | 'best-mp4'
  | '2160p'
  | '1440p'
  | '1080p'
  | '720p'
  | 'audio-mp3'
  | 'audio-m4a'
  | 'audio-opus';

export interface YtDlpOptions {
  subtitles?: boolean;
  subtitleLanguage?: string;
  metadata?: boolean;
  removeSponsors?: boolean;
}

export type JobStatus =
  | 'queued'
  | 'paused'
  | 'resolving'
  | 'downloading'
  | 'extracting'
  | 'uploading'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface CustomHeader {
  name: string;
  value: string;
}

export interface JobProgress {
  percent: number;
  bytesDone: number;
  bytesTotal: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
}

/** Where a picked file came from, so its hoster session can be renewed when the job runs. */
export interface JobSource {
  url: string;
  name?: string;
}

export type ChecksumAlgorithm = 'md5' | 'sha1' | 'sha256' | 'sha512';

export interface Checksum {
  algorithm: ChecksumAlgorithm;
  value: string;
}

export interface JobErrorInfo {
  code: string;
  title: string;
  hint: string;
  retryable: boolean;
}

export interface Job {
  id: string;
  url: string;
  partUrls?: string[];
  sources?: Record<string, JobSource>;
  folder: string;
  subfolder: string;
  destinationRemote: string;
  customFilename?: string;
  resolvedFilename?: string;
  resolverName?: string;
  /** What was uploaded, relative to the destination: a file, a folder, or '' for several items. */
  uploadedPath?: string;
  mode: TransferMode;
  conflictPolicy?: ConflictPolicy;
  ytDlpFormat?: YtDlpFormat;
  ytDlpOptions?: YtDlpOptions;
  autoExtract: boolean;
  autoRefreshJellyfin: boolean;
  renameMedia?: boolean;
  priority?: number;
  /** ISO time before which a queued job must not start: a scheduled start or a retry delay. */
  notBefore?: string;
  autoRetries?: number;
  headers: CustomHeader[];
  status: JobStatus;
  phaseLabel: string;
  progress: JobProgress;
  logs: string[];
  error?: string;
  errorInfo?: JobErrorInfo;
  /** The step that was running when the job failed, was cancelled or was paused. */
  stoppedAt?: JobStatus;
  /** Staging subfolder of the current run, kept so an interrupted job continues where it stopped. */
  stagingRun?: string;
  /** Set once files are ready, relative to the run folder: an interrupted upload skips the download. */
  uploadDir?: string;
  hasArchivePassword?: boolean;
  sizeBytes?: number;
  downloadMs?: number;
  uploadMs?: number;
  checksum?: Checksum;
  /** Set for files sent from the user's own device, which have no link to fetch again. */
  origin?: 'upload';
  /** Everything is in staging, so a retry can skip the download. */
  downloadComplete?: boolean;
  /** The staged files passed their checks and have their final names. */
  prepared?: boolean;
  /** ISO time until which the files of a failed job stay on the server for another try. */
  keptUntil?: string;
  /** The user saw a warning about these files and wants them anyway. */
  acceptWarnings?: boolean;
  /** Programs found in the download are deleted instead of stopping the job. */
  removePrograms?: boolean;
  linkCheck?: LinkCheck;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

/** What was learned about a waiting link before its turn came. */
export interface LinkCheck {
  sizeBytes?: number;
  /** More than one when the link is a folder. */
  files?: number;
  problem?: JobErrorInfo;
}

/** What to change before trying a failed job again. */
export interface RetryFix {
  archivePassword?: string;
  conflictPolicy?: ConflictPolicy;
  /** Upload the archive as it is. */
  keepArchive?: boolean;
  acceptWarnings?: boolean;
  removePrograms?: boolean;
  /** Fetch the files again instead of using the ones kept on the server. */
  downloadAgain?: boolean;
}

/** `finish` lets running transfers end; `pause` also stops downloads, which continue later. */
export type QueueHold = 'finish' | 'pause';

export interface QueueState {
  hold: QueueHold | null;
  /** Typical speeds of recent transfers, or null before there are any. */
  downloadBytesPerSec: number | null;
  uploadBytesPerSec: number | null;
}

export interface TrafficLimit {
  /** 0 means no limit. */
  limitGb: number;
  counts: 'both' | 'down' | 'up';
}

export interface TrafficStatus extends TrafficLimit {
  /** `YYYY-MM` in the server's time zone. */
  month: string;
  downBytes: number;
  upBytes: number;
  countedBytes: number;
  percent: number | null;
}

export interface HistoryEntry {
  id: string;
  url: string;
  filename: string;
  destination: string;
  hoster: string;
  bytes: number;
  finishedAt: string;
  /** False when the link needed a login that was never saved, or came from the user's device. */
  canRepeat: boolean;
}

export interface YearReview {
  year: number;
  years: number[];
  transfers: number;
  bytes: number;
  activeDays: number;
  longestStreakDays: number;
  nightTransfers: number;
  busiestMonth: { month: number; transfers: number; bytes: number } | null;
  favouriteWeekday: { weekday: number; transfers: number } | null;
  topHoster: { name: string; transfers: number } | null;
  topFolder: { path: string; transfers: number } | null;
  largest: { filename: string; bytes: number } | null;
  fastest: { filename: string; bytesPerSec: number } | null;
  months: number[];
}

export type HealthState = 'ok' | 'warning' | 'failed' | 'off';

export interface HealthCheck {
  id: string;
  name: string;
  state: HealthState;
  detail: string;
}

export interface HealthReport {
  checkedAt: string;
  checks: HealthCheck[];
}

export interface DuplicateMatch {
  url: string;
  state: 'active' | 'completed';
  filename: string;
  destination: string;
  finishedAt?: string;
}

export interface CreateJobsRequest {
  urls: string[];
  folder: string;
  existingSubfolder?: string;
  newSubfolder?: string;
  customFilename?: string;
  customFilenames?: Record<string, string>;
  sources?: Record<string, JobSource>;
  mode: TransferMode;
  conflictPolicy?: ConflictPolicy;
  ytDlpFormat?: YtDlpFormat;
  ytDlpOptions?: YtDlpOptions;
  autoExtract: boolean;
  /** ISO time to start at. Omit to start as soon as a slot is free. */
  startAt?: string;
  checksum?: string;
  /** Queue links that are already in the queue or were downloaded before. */
  allowDuplicates?: boolean;
  archivePassword?: string;
  autoRefreshJellyfin: boolean;
  renameMedia?: boolean;
  headers?: CustomHeader[];
}

export type PresetOptions = Partial<
  Pick<
    CreateJobsRequest,
    | 'mode'
    | 'conflictPolicy'
    | 'ytDlpFormat'
    | 'ytDlpOptions'
    | 'autoExtract'
    | 'autoRefreshJellyfin'
    | 'renameMedia'
  >
>;

export interface DestinationPreset {
  id: string;
  name: string;
  path: string;
  options: PresetOptions;
}

export interface ApiTokenInfo {
  id: string;
  name: string;
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface LifetimeStats {
  transfers: number;
  bytes: number;
  firstAt: string | null;
  last30Days: { transfers: number; bytes: number };
  largest: { filename: string; bytes: number } | null;
  fastest: { filename: string; bytesPerSec: number } | null;
  busiestDay: { date: string; transfers: number } | null;
  hosters: Array<{ name: string; transfers: number; bytes: number }>;
}

export interface DiskStatus {
  freeBytes: number;
  totalBytes: number;
}

export interface CpuStats {
  percent: number;
  cores: number;
  loadAvg1m: number;
}

export interface MemoryStats {
  usedBytes: number;
  totalBytes: number;
  usedPercent: number;
}

export interface DriveQuotaStats {
  usedBytes: number;
  freeBytes: number;
  totalBytes: number;
}

export interface SystemStats {
  cpu: CpuStats;
  memory: MemoryStats;
  disk: DiskStatus & { usedPercent: number };
  driveQuota: DriveQuotaStats | null;
}

export type FileCategory = 'video' | 'archive' | 'audio' | 'book' | 'other';

export interface ResolvedTarget {
  downloadUrl: string;
  filename?: string;
  sizeBytes?: number;
  mimeType?: string;
  headers?: CustomHeader[];
  checksum?: Checksum;
  sourceUrl?: string;
  hoster: string;
  category?: FileCategory;
  engine?: 'aria2c' | 'yt-dlp';
  note?: string;
}

export interface InspectRequest {
  urls: string[];
  headers?: CustomHeader[];
}

export interface InspectResponse {
  items: ResolvedTarget[];
  warnings: string[];
  diskFreeBytes: number;
  minFreeDiskBytes: number;
  totalKnownBytes: number;
  fitsOnDisk: boolean;
}
