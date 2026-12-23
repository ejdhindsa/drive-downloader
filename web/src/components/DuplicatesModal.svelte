<script lang="ts">
  import type { DuplicateMatch } from '../api/types';
  import Modal from './Modal.svelte';

  interface Props {
    duplicates: DuplicateMatch[];
    totalUrls: number;
    busy: boolean;
    onClose: () => void;
    onSkip: () => void;
    onDownloadAgain: () => void;
  }

  let { duplicates, totalUrls, busy, onClose, onSkip, onDownloadAgain }: Props = $props();

  let newCount = $derived(totalUrls - duplicates.length);
</script>

<Modal
  open={duplicates.length > 0}
  title={duplicates.length === 1 ? 'You already have this one' : 'You already have some of these'}
  {busy}
  width="34rem"
  {onClose}
>
  <ul>
    {#each duplicates as item (item.url)}
      <li>
        <strong>{item.filename}</strong>
        <span>
          {#if item.state === 'active'}
            In the queue now, going to
          {:else}
            Downloaded {new Date(item.finishedAt ?? '').toLocaleDateString([], { dateStyle: 'medium' })} to
          {/if}
          <span class="mono">{item.destination}</span>
        </span>
      </li>
    {/each}
  </ul>

  {#snippet footer()}
    <button type="button" class="secondary" disabled={busy} onclick={onDownloadAgain}>
      Download again
    </button>
    {#if newCount > 0}
      <button type="button" class="primary" disabled={busy} onclick={onSkip}>
        Skip and queue the other {newCount}
      </button>
    {/if}
  {/snippet}
</Modal>

<style>
  ul {
    display: grid;
    gap: var(--uw-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: grid;
    gap: var(--uw-space-1);
    padding: var(--uw-space-3);
    background: var(--uw-bg-subtle);
    border: 1px solid var(--uw-border-subtle);
    border-radius: var(--uw-radius-md);
    font-size: var(--uw-font-size-xs);
    color: var(--uw-fg-muted);
    overflow-wrap: anywhere;
  }

  strong {
    color: var(--uw-fg-heading);
    font-size: var(--uw-font-size-sm);
  }
</style>
