<script lang="ts">
  import { downloadAgain, searchHistory } from '../api/client';
  import type { HistoryEntry } from '../api/types';
  import { toasts } from '../stores/toasts.svelte';
  import { transferStore } from '../stores/transferStore.svelte';
  import { formatBytes } from '../utils/format';
  import Modal from './Modal.svelte';

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  const TYPING_PAUSE_MS = 250;

  let { open, onClose }: Props = $props();
  let query = $state('');
  let entries = $state<HistoryEntry[]>([]);
  let total = $state(0);
  let loaded = $state(false);
  let busy = $state(false);
  let latestSearch = 0;

  let root = $derived(`${transferStore.config?.rcloneRoot ?? ''}/`);

  async function load(offset: number) {
    const search = ++latestSearch;
    try {
      const page = await searchHistory(query, offset);
      if (search !== latestSearch) return;
      entries = offset === 0 ? page.entries : [...entries, ...page.entries];
      total = page.total;
      loaded = true;
    } catch (err) {
      toasts.push('danger', err instanceof Error ? err.message : 'Could not load the history');
    }
  }

  $effect(() => {
    if (!open) return;
    void query;
    const timer = setTimeout(() => void load(0), loaded ? TYPING_PAUSE_MS : 0);
    return () => clearTimeout(timer);
  });

  async function repeat(entry: HistoryEntry) {
    busy = true;
    try {
      await downloadAgain(entry.id);
      toasts.push('success', `Queued "${entry.filename}" again.`);
    } catch (err) {
      toasts.push('danger', err instanceof Error ? err.message : 'Could not queue it again');
    } finally {
      busy = false;
    }
  }

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
</script>

<Modal {open} title="Download history" width="46rem" {onClose}>
  <input
    type="search"
    aria-label="Search the history"
    placeholder="Search by file, folder or link"
    bind:value={query}
  />
  {#if loaded && entries.length === 0}
    <p>{query.trim() ? `Nothing matches "${query.trim()}".` : 'Finished transfers appear here.'}</p>
  {/if}
  <ul>
    {#each entries as entry (entry.id)}
      <li>
        <div>
          <strong>{entry.filename}</strong>
          <span>
            {formatDate(entry.finishedAt)} · {formatBytes(entry.bytes)} · {entry.hoster} ·
            {entry.destination.replace(root, '')}
          </span>
        </div>
        <div class="settings-actions">
          <a href={`/api/history/${entry.id}/drive`} target="_blank" rel="noopener">Open in Drive</a>
          {#if entry.canRepeat}
            <button type="button" class="secondary" disabled={busy} onclick={() => repeat(entry)}>
              Download again
            </button>
          {/if}
        </div>
      </li>
    {/each}
  </ul>
  {#if entries.length < total}
    <button type="button" class="secondary" onclick={() => load(entries.length)}>
      Show more ({total - entries.length} left)
    </button>
  {/if}
</Modal>

<style>
  input {
    width: 100%;
    padding: var(--uw-space-2) var(--uw-space-3);
    background: var(--uw-bg-subtle);
    color: var(--uw-fg-default);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-md);
    font-size: var(--uw-font-size-sm);
  }

  p,
  li span {
    color: var(--uw-fg-muted);
    font-size: var(--uw-font-size-xs);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--uw-space-2) var(--uw-space-3);
    padding: var(--uw-space-3) 0;
    border-bottom: 1px solid var(--uw-border-subtle);
  }

  li > :first-child {
    display: grid;
    flex: 1 1 18rem;
    gap: var(--uw-space-1);
    min-width: 0;
  }

  strong,
  li span {
    overflow-wrap: anywhere;
  }

  strong {
    font-size: var(--uw-font-size-sm);
  }

  a {
    align-self: center;
    color: var(--uw-brand-fg);
    font-size: var(--uw-font-size-xs);
  }
</style>
