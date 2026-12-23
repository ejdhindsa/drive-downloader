<script lang="ts">
  import { setQueueHold } from '../api/client';
  import type { QueueHold } from '../api/types';
  import { toasts } from '../stores/toasts.svelte';
  import { transferStore } from '../stores/transferStore.svelte';

  let busy = $state(false);
  let hold = $derived(transferStore.queueState.hold);

  async function change(next: QueueHold | null) {
    busy = true;
    try {
      transferStore.queueState = await setQueueHold(next);
    } catch (err) {
      toasts.push('danger', err instanceof Error ? err.message : 'Could not change the queue');
    } finally {
      busy = false;
    }
  }
</script>

{#if hold}
  <div class="held" role="status">
    <span>
      {#if hold === 'finish' && transferStore.isTransferring}
        <strong>Finishing the current transfers.</strong> Nothing new starts after them.
      {:else}
        <strong>The queue is paused.</strong>
        {transferStore.isTransferring
          ? 'Uploads that already started run to their end.'
          : 'Nothing starts until you resume it.'}
      {/if}
    </span>
    <button type="button" class="primary" disabled={busy} onclick={() => change(null)}>Resume</button>
  </div>
{:else if transferStore.activeCount > 0}
  <div class="controls">
    <button type="button" class="secondary" disabled={busy} onclick={() => change('pause')}>
      Pause all
    </button>
    {#if transferStore.isTransferring}
      <button type="button" class="secondary" disabled={busy} onclick={() => change('finish')}>
        Finish current, then stop
      </button>
    {/if}
  </div>
{/if}

<style>
  .held {
    display: flex;
    flex: 1 1 100%;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--uw-space-2);
    padding: var(--uw-space-3);
    background: var(--uw-warning-bg);
    border: 1px solid var(--uw-warning-border);
    border-radius: var(--uw-radius-lg);
    color: var(--uw-warning-fg);
    font-size: var(--uw-font-size-xs);
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: var(--uw-space-2);
  }
</style>
