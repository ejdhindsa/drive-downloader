import type {
  ApiTokenInfo,
  AppConfigResponse,
  CreateFolderResponse,
  CreateJobsPayload,
  DestinationPreset,
  DuplicateMatch,
  FoldersResponse,
  InspectPayload,
  InspectResponse,
  Job,
  LifetimeStats,
  MediaPreviewItem,
  RefreshResponse,
  SystemStatsResponse,
  YtDlpStatus,
} from './types';

export class DuplicateTransferError extends Error {
  constructor(
    message: string,
    readonly duplicates: DuplicateMatch[],
  ) {
    super(message);
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: unknown = null;

  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `Request failed (HTTP ${res.status})`;
    if (res.status === 409 && typeof data === 'object' && data !== null && 'duplicates' in data) {
      throw new DuplicateTransferError(errMsg, data.duplicates as DuplicateMatch[]);
    }
    throw new Error(errMsg);
  }

  return data as T;
}

export function fetchConfig(): Promise<AppConfigResponse> {
  return requestJson<AppConfigResponse>('/api/config');
}

export function fetchStats(): Promise<SystemStatsResponse> {
  return requestJson<SystemStatsResponse>('/api/stats');
}

export function fetchFolders(path = '', refresh = false): Promise<FoldersResponse> {
  const params = new URLSearchParams();
  if (path) params.set('path', path);
  if (refresh) params.set('refresh', '1');
  const query = params.toString();
  return requestJson<FoldersResponse>(`/api/folders${query ? `?${query}` : ''}`);
}

export function createFolder(path: string): Promise<CreateFolderResponse> {
  return requestJson<CreateFolderResponse>('/api/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

export async function fetchJobs(): Promise<Job[]> {
  const data = await requestJson<{ jobs: Job[] }>('/api/jobs');
  return data.jobs ?? [];
}

export function inspectUrls(payload: InspectPayload): Promise<InspectResponse> {
  return requestJson<InspectResponse>('/api/inspect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function enqueueJobs(payload: CreateJobsPayload): Promise<Job[]> {
  const data = await requestJson<{ jobs: Job[] }>('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return data.jobs ?? [];
}

export async function cancelJob(id: string): Promise<Job> {
  const data = await requestJson<{ job: Job }>(`/api/jobs/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
  });
  return data.job;
}

export async function pauseJob(id: string): Promise<Job> {
  const data = await requestJson<{ job: Job }>(`/api/jobs/${encodeURIComponent(id)}/pause`, {
    method: 'POST',
  });
  return data.job;
}

export async function resumeJob(id: string): Promise<Job> {
  const data = await requestJson<{ job: Job }>(`/api/jobs/${encodeURIComponent(id)}/resume`, {
    method: 'POST',
  });
  return data.job;
}

export async function prioritizeJob(id: string): Promise<Job> {
  const data = await requestJson<{ job: Job }>(`/api/jobs/${encodeURIComponent(id)}/prioritize`, {
    method: 'POST',
  });
  return data.job;
}

export async function retryAllFailed(): Promise<number> {
  const data = await requestJson<{ retried: number }>('/api/jobs/retry-failed', {
    method: 'POST',
  });
  return data.retried ?? 0;
}

export async function cancelAllActive(): Promise<number> {
  const data = await requestJson<{ cancelled: number }>('/api/jobs/cancel-all', {
    method: 'POST',
  });
  return data.cancelled ?? 0;
}

export async function retryJob(id: string): Promise<Job> {
  const data = await requestJson<{ job: Job }>(`/api/jobs/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
  });
  return data.job;
}

export async function deleteJob(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function clearFinishedJobs(): Promise<string[]> {
  return (await requestJson<{ ids: string[] }>('/api/jobs', { method: 'DELETE' })).ids;
}

export async function restoreJobs(ids: string[]): Promise<void> {
  await requestJson('/api/jobs/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
}

export function triggerMediaRefresh(): Promise<RefreshResponse> {
  return requestJson<RefreshResponse>('/api/media/refresh', {
    method: 'POST',
  });
}

export async function sendPresenceHeartbeat(): Promise<void> {
  try {
    await fetch('/api/presence', { method: 'POST' });
  } catch {
    // Presence heartbeats are best-effort.
  }
}

export function fetchYtDlpStatus(): Promise<YtDlpStatus> {
  return requestJson<YtDlpStatus>('/api/ytdlp');
}

export function uploadYtDlpCookies(cookies: string): Promise<{ cookies: boolean }> {
  return requestJson('/api/ytdlp/cookies', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cookies }),
  });
}

export function removeYtDlpCookies(): Promise<{ cookies: boolean }> {
  return requestJson('/api/ytdlp/cookies', { method: 'DELETE' });
}

export function updateYtDlp(): Promise<YtDlpStatus> {
  return requestJson<YtDlpStatus>('/api/ytdlp/update', { method: 'POST' });
}

export async function previewMediaNames(names: string[]): Promise<MediaPreviewItem[]> {
  const data = await requestJson<{ items: MediaPreviewItem[] }>('/api/media/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ names }),
  });
  return data.items;
}

export async function fetchPresets(): Promise<DestinationPreset[]> {
  return (await requestJson<{ presets: DestinationPreset[] }>('/api/presets')).presets;
}

export async function savePreset(
  preset: Omit<DestinationPreset, 'id'>,
): Promise<DestinationPreset> {
  const data = await requestJson<{ preset: DestinationPreset }>('/api/presets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(preset),
  });
  return data.preset;
}

export async function deletePreset(id: string): Promise<void> {
  await requestJson(`/api/presets/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function fetchApiTokens(): Promise<ApiTokenInfo[]> {
  return (await requestJson<{ tokens: ApiTokenInfo[] }>('/api/tokens')).tokens;
}

export function createApiToken(name: string): Promise<{ token: string; info: ApiTokenInfo }> {
  return requestJson('/api/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

export async function revokeApiToken(id: string): Promise<void> {
  await requestJson(`/api/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function fetchLifetimeStats(): Promise<LifetimeStats> {
  return requestJson<LifetimeStats>('/api/stats/lifetime');
}
