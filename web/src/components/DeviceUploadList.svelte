<script lang="ts">
  import { deviceUploads } from '../stores/deviceUploads.svelte';
  import { formatBytes, formatSpeed } from '../utils/format';

  let hasUploads = $derived(deviceUploads.items.length > 0);

  $effect(() => {
    if (!hasUploads) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });
</script>

{#if hasUploads}
  <section aria-label="Files being sent from this device">
    <p>Sending from this device. Keep this page open.</p>
    <ul>
      {#each deviceUploads.items as item (item.key)}
        <li>
          <span class="name">{item.name}</span>
          <button type="button" class="secondary" onclick={() => deviceUploads.cancel(item.key)}>
            Cancel
          </button>
          <progress max={item.sizeBytes} value={item.sentBytes} aria-label={item.name}></progress>
          <span class="mono facts">
            {#if item.state === 'waiting'}
              Waiting, {formatBytes(item.sizeBytes)}
            {:else if item.state === 'reconnecting'}
              Connection lost, trying again
            {:else}
              {formatBytes(item.sentBytes)} / {formatBytes(item.sizeBytes)}, {formatSpeed(item.bytesPerSec)}
            {/if}
          </span>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  section {
    display: grid;
    gap: var(--uw-space-2);
    padding: var(--uw-space-3);
    background: var(--uw-info-bg);
    border: 1px solid var(--uw-info-border);
    border-radius: var(--uw-radius-lg);
  }

  p,
  .facts {
    color: var(--uw-info-fg);
    font-size: var(--uw-font-size-xs);
  }

  ul {
    display: grid;
    gap: var(--uw-space-3);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--uw-space-1) var(--uw-space-2);
  }

  .name {
    overflow-wrap: anywhere;
    font-size: var(--uw-font-size-sm);
    font-weight: var(--uw-font-weight-semibold);
  }

  progress,
  .facts {
    grid-column: 1 / -1;
  }

  progress {
    width: 100%;
    height: 0.4rem;
    accent-color: var(--uw-info-solid);
  }
</style>
