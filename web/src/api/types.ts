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

export interface JobSource {
  url: string;
  name?: string;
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
  folder: string;
  subfolder: string;
  destinationRemote: string;
  customFilename?: string;
  resolvedFilename?: string;
  resolverName?: string;
  /** What was uploaded, relative to the destination: a file, a folder, or '' for several items. */
  uploadedPath?: string;
  mode: TransferMode;
  ytDlpFormat?: YtDlpFormat;
  ytDlpOptions?: YtDlpOptions;
  autoExtract: boolean;
  autoRefreshJellyfin: boolean;
  renameMedia?: boolean;
  conflictPolicy?: ConflictPolicy;
  priority?: number;
  notBefore?: string;
  autoRetries?: number;
  headers: CustomHeader[];
  status: JobStatus;
  phaseLabel: string;
  progress: JobProgress;
  logs: string[];
  error?: string;
  errorInfo?: JobErrorInfo;
  stoppedAt?: JobStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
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

export interface SystemStatsResponse {
  cpu: CpuStats;
  memory: MemoryStats;
  disk: DiskStatus & { usedPercent: number };
  driveQuota: DriveQuotaStats | null;
}

export interface AppConfigResponse {
  rcloneRoot: string;
  jellyfinConfigured: boolean;
  rcloneRcConfigured: boolean;
  audiobookshelfConfigured: boolean;
  postUploadWebhookConfigured: boolean;
  notificationsConfigured: boolean;
  notifyInactiveSeconds: number;
  tmdbConfigured: boolean;
  proxyConfigured: boolean;
  ytDlpAvailable: boolean;
  maxConcurrentJobs: number;
  minFreeDiskBytes: number;
  maxExtractBytes: number;
  disk: DiskStatus;
}

export interface MediaPreviewItem {
  name: string;
  path?: string;
  source?: 'tmdb' | 'filename';
}

export interface YtDlpStatus {
  available: boolean;
  version?: string;
  source?: 'updated' | 'image';
  cookies: boolean;
}

export interface FoldersResponse {
  root: string;
  path: string;
  folders: string[];
}

export interface CreateFolderResponse {
  root: string;
  path: string;
  remoteTarget: string;
}

export interface DuplicateMatch {
  url: string;
  state: 'active' | 'completed';
  filename: string;
  destination: string;
  finishedAt?: string;
}

export interface CreateJobsPayload {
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
  allowDuplicates?: boolean;
  archivePassword?: string;
  autoRefreshJellyfin: boolean;
  renameMedia?: boolean;
  headers?: CustomHeader[];
}

export type PresetOptions = Partial<
  Pick<
    CreateJobsPayload,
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

export interface RefreshResponse {
  rcloneRefreshed: boolean;
  jellyfinRefreshed: boolean;
  audiobookshelfRefreshed: boolean;
  webhookTriggered: boolean;
  messages: string[];
}

export type FileCategory = 'video' | 'archive' | 'audio' | 'book' | 'other';

export interface ResolvedTarget {
  downloadUrl: string;
  filename?: string;
  sizeBytes?: number;
  mimeType?: string;
  sourceUrl?: string;
  hoster: string;
  category?: FileCategory;
  engine?: 'aria2c' | 'yt-dlp';
  note?: string;
}

export interface InspectPayload {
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

export type ConnectionState = 'connecting' | 'live' | 'reconnecting';
