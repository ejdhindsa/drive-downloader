<script lang="ts">
  import { previewMediaNames } from '../api/client';
  import type { MediaPreviewItem } from '../api/types';

  interface Props {
    names: string[];
  }

  let { names }: Props = $props();
  let items = $state<MediaPreviewItem[]>([]);

  $effect(() => {
    const wanted = names;
    if (wanted.length === 0) {
      items = [];
      return;
    }
    let stale = false;
    const timer = setTimeout(async () => {
      const result = await previewMediaNames(wanted).catch(() => []);
      if (!stale) items = result;
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  });
</script>

{#if items.length > 0}
  <ul class="mono" aria-label="New names">
    {#each items as item (item.name)}
      <li class:kept={!item.path}>
        {item.path ?? `${item.name} (kept, no title and year found)`}
        {#if item.source === 'tmdb'}<span>TMDB</span>{/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  ul {
    display: grid;
    gap: var(--uw-space-1);
    max-height: 9rem;
    margin: 0;
    padding: var(--uw-space-2) var(--uw-space-3);
    overflow-y: auto;
    list-style: none;
    background: var(--uw-bg-subtle);
    border: 1px solid var(--uw-border-subtle);
    border-radius: var(--uw-radius-md);
    font-size: var(--uw-font-size-xs);
    overflow-wrap: anywhere;
  }

  .kept {
    color: var(--uw-fg-muted);
  }

  span {
    color: var(--uw-info-fg);
    font-weight: var(--uw-font-weight-semibold);
  }
</style>
