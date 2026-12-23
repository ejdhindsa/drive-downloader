export const DEFAULT_SETTINGS = { url: '', token: '', target: '' };

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await chrome.storage.local.get(DEFAULT_SETTINGS)) };
}

export function originPattern(rawUrl) {
  const { protocol, hostname } = new URL(rawUrl);
  return `${protocol}//${hostname}/*`;
}

/** Runs bridge.js on the user's own server only, so its Open in browser button can reach us. */
export async function connectToApp(serverUrl) {
  const script = {
    id: 'app-bridge',
    js: ['bridge.js'],
    matches: [originPattern(serverUrl)],
    runAt: 'document_start',
  };
  await chrome.scripting.unregisterContentScripts({ ids: [script.id] }).catch(() => {});
  await chrome.scripting.registerContentScripts([script]);
}

export class ApiError extends Error {
  constructor(message, duplicates) {
    super(message);
    this.duplicates = duplicates;
  }
}

export async function callApi(settings, method, path, body) {
  if (!settings.url || !settings.token) {
    throw new ApiError('Open the extension options and add your server first.');
  }
  let response;
  try {
    response = await fetch(`${settings.url}/api/ext${path}`, {
      method,
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${settings.token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Could not reach your server.');
  }
  const data = await response.json().catch(() => null);
  if (!data) {
    throw new ApiError(
      `Your server answered with a login or error page (HTTP ${response.status}). Let /api/ext/* through your proxy.`,
    );
  }
  if (!response.ok) throw new ApiError(data.error ?? `HTTP ${response.status}`, data.duplicates);
  return data;
}

/** `target` is "preset:<id>" or a folder path such as "Movies/4K". */
export function buildJobsRequest(urls, target, extra = {}) {
  const destination = target.startsWith('preset:')
    ? { preset: target.slice('preset:'.length) }
    : { path: target };
  return { urls, ...destination, ...extra };
}

/** The headers that let the server repeat a download this browser was allowed to start. */
export function sessionHeaders({ cookies, userAgent, referrer }) {
  const headers = [{ name: 'User-Agent', value: userAgent }];
  if (referrer && /^https?:/.test(referrer)) headers.push({ name: 'Referer', value: referrer });
  if (cookies.length > 0) {
    headers.push({ name: 'Cookie', value: cookies.map((c) => `${c.name}=${c.value}`).join('; ') });
  }
  return headers;
}
