import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppConfig } from '../config';
import type { ConflictPolicy, CustomHeader, JobProgress } from '../types';
import { attachAbortKill } from '../utils/process';
import { sanitizeRelativePath } from '../utils/security';
import type { UploadTuning } from './upload-memory';

const execFileAsync = promisify(execFile);

interface CacheEntry {
  expiresAt: number;
  folders: string[];
}

const folderCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 15_000;

export function clearFolderCache(): void {
  folderCache.clear();
}

export async function listDriveDirectories(
  config: AppConfig,
  relativePath: string,
  bypassCache = false,
): Promise<string[]> {
  const remoteTarget = relativePath
    ? `${config.rcloneRoot}/${relativePath}`
    : config.rcloneRoot;

  const now = Date.now();
  if (!bypassCache) {
    const cached = folderCache.get(remoteTarget);
    if (cached && cached.expiresAt > now) {
      return cached.folders;
    }
  }

  const { stdout } = await execFileAsync(
    'rclone',
    ['--config', config.rcloneConfig, 'lsf', '--dirs-only', '--format', 'p', remoteTarget],
    { timeout: 25_000, maxBuffer: 2 * 1024 * 1024 },
  );

  const folders = stdout
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\/+$/, ''))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

  folderCache.set(remoteTarget, {
    expiresAt: now + CACHE_TTL_MS,
    folders,
  });

  return folders;
}

export function buildCreateDirectoryTarget(
  rcloneRoot: string,
  relativePath: string,
): { sanitizedPath: string; remoteTarget: string } {
  const sanitizedPath = sanitizeRelativePath(relativePath);
  if (!sanitizedPath) {
    throw new Error('Folder path cannot be empty');
  }
  const cleanRoot = rcloneRoot.replace(/\/+$/, '');
  return {
    sanitizedPath,
    remoteTarget: `${cleanRoot}/${sanitizedPath}`,
  };
}

export async function createDriveDirectory(
  config: AppConfig,
  relativePath: string,
): Promise<{ path: string; remoteTarget: string }> {
  const { sanitizedPath, remoteTarget } = buildCreateDirectoryTarget(
    config.rcloneRoot,
    relativePath,
  );

  await execFileAsync(
    'rclone',
    ['--config', config.rcloneConfig, 'mkdir', remoteTarget],
    { timeout: 25_000, maxBuffer: 512 * 1024 },
  );

  clearFolderCache();
  return { path: sanitizedPath, remoteTarget };
}

interface RcloneStatsTransfer {
  name?: string;
  size?: number;
  bytes?: number;
  percentage?: number;
  speed?: number;
  eta?: number;
}

interface RcloneLogEntry {
  level?: string;
  msg?: string;
  stats?: {
    bytes?: number;
    totalBytes?: number;
    speed?: number;
    eta?: number | null;
    transferring?: RcloneStatsTransfer[];
  };
}

export interface RcloneTransferCallbacks {
  signal: AbortSignal;
  onProgress: (progress: JobProgress, filename?: string) => void;
  onLog: (line: string) => void;
}

export function buildProxyEnv(
  proxyUrl: string | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv | undefined {
  if (!proxyUrl) return undefined;
  return {
    ...baseEnv,
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
  };
}

function spawnRcloneWithStats(
  args: string[],
  callbacks: RcloneTransferCallbacks,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (callbacks.signal.aborted) {
      reject(new Error('Cancelled'));
      return;
    }

    const child = spawn('rclone', args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    const abortHandle = attachAbortKill(child, callbacks.signal);
    let lastErrorLine = '';

    let lineBuffer = '';
    const processChunk = (chunk: Buffer) => {
      lineBuffer += chunk.toString('utf8');
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        if (line.startsWith('{')) {
          try {
            const parsed = JSON.parse(line) as RcloneLogEntry;
            if (parsed.stats) {
              const bytesDone = parsed.stats.bytes ?? 0;
              const bytesTotal = parsed.stats.totalBytes ?? 0;
              const speedBytesPerSec = parsed.stats.speed ?? 0;
              const etaSeconds =
                typeof parsed.stats.eta === 'number' && Number.isFinite(parsed.stats.eta)
                  ? Math.max(0, Math.round(parsed.stats.eta))
                  : null;
              const percent =
                bytesTotal > 0
                  ? Math.min(100, Math.round((bytesDone / bytesTotal) * 1000) / 10)
                  : 0;

              const activeName = parsed.stats.transferring?.[0]?.name;
              callbacks.onProgress(
                { percent, bytesDone, bytesTotal, speedBytesPerSec, etaSeconds },
                activeName,
              );
              continue;
            }
            if (parsed.msg) {
              const msg = parsed.msg.trim();
              if (parsed.level === 'error') {
                lastErrorLine = msg;
              }
              if (msg && msg !== 'Transferred:' && !msg.startsWith('Checks:')) {
                callbacks.onLog(`[rclone] ${msg}`);
              }
              continue;
            }
          } catch {
            // Fall through to plain-text logging
          }
        }

        lastErrorLine = line;
        callbacks.onLog(`[rclone] ${line}`);
      }
    };

    child.stdout.on('data', processChunk);
    child.stderr.on('data', processChunk);

    child.on('error', (err) => {
      abortHandle.cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      abortHandle.cleanup();
      if (abortHandle.wasAborted() || callbacks.signal.aborted) {
        reject(new Error('Cancelled'));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(lastErrorLine || `rclone exited with code ${code ?? 'unknown'}`));
      }
    });
  });
}

export function pickNonCollidingName(filename: string, existingNames: Set<string>): string {
  if (!existingNames.has(filename)) return filename;
  const ext = path.extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  let counter = 1;
  while (existingNames.has(`${stem} (${counter})${ext}`)) {
    counter += 1;
  }
  return `${stem} (${counter})${ext}`;
}

export async function listRemoteFileNames(config: AppConfig, remoteDir: string): Promise<Set<string>> {
  try {
    const { stdout } = await execFileAsync(
      'rclone',
      ['--config', config.rcloneConfig, 'lsf', '--files-only', '--format', 'p', remoteDir],
      { timeout: 20_000, maxBuffer: 2 * 1024 * 1024 },
    );
    return new Set(
      stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

export async function resolveLocalCollisions(
  config: AppConfig,
  localDir: string,
  destRemoteDir: string,
  onLog: (line: string) => void,
): Promise<void> {
  const byFolder = new Map<string, string[]>();
  for (const file of await listRemainingFiles(localDir)) {
    const folder = path.dirname(file);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), path.basename(file)]);
  }

  for (const [folder, names] of byFolder) {
    const remoteDir = folder === '.' ? destRemoteDir : `${destRemoteDir}/${folder}`;
    const existing = await listRemoteFileNames(config, remoteDir);
    const taken = new Set([...existing, ...names]);
    for (const name of names) {
      if (!existing.has(name)) continue;
      const nextName = pickNonCollidingName(name, taken);
      taken.add(nextName);
      await fs.rename(path.join(localDir, folder, name), path.join(localDir, folder, nextName));
      onLog(`Renamed colliding file "${name}" -> "${nextName}"`);
    }
  }
}

export async function runRcloneCopyUrl(
  config: AppConfig,
  opts: {
    url: string;
    destRemoteDir: string;
    customFilename?: string;
    conflictPolicy?: ConflictPolicy;
    headers: CustomHeader[];
    proxyUrl?: string;
    tuning: UploadTuning;
  },
  callbacks: RcloneTransferCallbacks,
): Promise<void> {
  if (opts.headers.length > 0) {
    throw new Error('Custom HTTP headers are only supported in Staged mode');
  }

  const policy = opts.conflictPolicy ?? 'skip';
  let targetFilename = opts.customFilename;
  if (policy === 'rename' && targetFilename) {
    const existing = await listRemoteFileNames(config, opts.destRemoteDir);
    const nextName = pickNonCollidingName(targetFilename, existing);
    if (nextName !== targetFilename) {
      callbacks.onLog(`Renamed colliding target "${targetFilename}" -> "${nextName}"`);
      targetFilename = nextName;
    }
  }

  const args = ['--config', config.rcloneConfig, 'copyurl', opts.url];

  if (targetFilename) {
    args.push(`${opts.destRemoteDir}/${targetFilename}`);
  } else {
    args.push(`${opts.destRemoteDir}/`, '--auto-filename', '--header-filename');
  }

  if (policy !== 'overwrite') {
    args.push('--no-clobber');
  }

  args.push(
    ...opts.tuning.args,
    '--use-json-log',
    '--stats',
    '1s',
    '--stats-log-level',
    'NOTICE',
  );

  const proxyEnv = buildProxyEnv(opts.proxyUrl ?? config.downloadProxy);
  await spawnRcloneWithStats(args, callbacks, proxyEnv);
  clearFolderCache();
}

export async function listRemainingFiles(rootDir: string, currentDir = rootDir): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(currentDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return [];
    }
    throw err;
  }

  const remaining: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      remaining.push(...(await listRemainingFiles(rootDir, fullPath)));
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      remaining.push(path.relative(rootDir, fullPath));
    }
  }
  return remaining.sort();
}

export async function assertNoSkippedFiles(localDir: string, destRemoteDir: string): Promise<void> {
  const skippedFiles = await listRemainingFiles(localDir);
  if (skippedFiles.length > 0) {
    const preview = skippedFiles.slice(0, 5).join(', ');
    const more = skippedFiles.length > 5 ? ` (+${skippedFiles.length - 5} more)` : '';
    throw new Error(
      `Upload skipped ${skippedFiles.length} file(s) already existing at ${destRemoteDir}: ${preview}${more}`,
    );
  }
}

export async function runRcloneMove(
  config: AppConfig,
  opts: {
    localDir: string;
    destRemoteDir: string;
    conflictPolicy?: ConflictPolicy;
    tuning: UploadTuning;
  },
  callbacks: RcloneTransferCallbacks,
): Promise<void> {
  const policy = opts.conflictPolicy ?? 'skip';
  const args = ['--config', config.rcloneConfig, 'move', opts.localDir, opts.destRemoteDir];
  if (policy !== 'overwrite') {
    args.push('--ignore-existing');
  }

  args.push(
    '--delete-empty-src-dirs',
    '--no-traverse',
    ...opts.tuning.args,
    '--use-json-log',
    '--stats',
    '1s',
    '--stats-log-level',
    'NOTICE',
  );

  await spawnRcloneWithStats(args, callbacks);
  clearFolderCache();
}

const DRIVE_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/;

/**
 * Finds the item's own Drive page. Unlike `rclone link`, this never changes who can see the file.
 */
export async function findDriveUrl(config: AppConfig, remotePath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      'rclone',
      ['--config', config.rcloneConfig, 'lsjson', '--stat', remotePath],
      { timeout: 20_000, maxBuffer: 512 * 1024 },
    );
    const item = JSON.parse(stdout) as { ID?: string; IsDir?: boolean } | null;
    if (!item?.ID || !DRIVE_ID_PATTERN.test(item.ID)) return null;
    return item.IsDir
      ? `https://drive.google.com/drive/folders/${item.ID}`
      : `https://drive.google.com/file/d/${item.ID}/view`;
  } catch {
    return null;
  }
}
