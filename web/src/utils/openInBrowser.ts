import type { CreateJobsPayload, PresetOptions } from '../api/types';
import { toasts } from '../stores/toasts.svelte';

export interface CatchRequest {
  url: string;
  path: string;
  options: PresetOptions & Pick<CreateJobsPayload, 'archivePassword'>;
}

/** Set on the page by `extension/bridge.js`. */
const hasExtension = () => document.documentElement.dataset.downloadCatcher === 'ready';

/** Opens a page in this browser. The extension then hands its next download to the server. */
export function openInBrowser(request: CatchRequest): void {
  if (hasExtension()) {
    // Svelte state objects are proxies, which postMessage cannot copy.
    const message = JSON.parse(JSON.stringify(request)) as CatchRequest;
    window.postMessage({ ...message, type: 'drive-downloader:catch' }, window.location.origin);
    toasts.push('info', 'Start the download on that page. It will show up here.');
    return;
  }
  window.open(request.url, '_blank', 'noopener');
  toasts.push(
    'info',
    'Opened in a new tab. Install the browser extension to send its download here.',
  );
}
