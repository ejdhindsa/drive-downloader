<script lang="ts">
  import { fetchTraffic, saveTrafficLimit } from '../api/client';
  import type { TrafficLimit, TrafficStatus } from '../api/types';
  import { toasts } from '../stores/toasts.svelte';
  import { formatBytes } from '../utils/format';

  let status = $state<TrafficStatus | null>(null);
  let editing = $state(false);
  let limitGb = $state(0);
  let counts = $state<TrafficLimit['counts']>('both');

  $effect(() => {
    fetchTraffic().then(show, () => {});
  });

  function show(next: TrafficStatus) {
    status = next;
    ({ limitGb, counts } = next);
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    try {
      show(await saveTrafficLimit({ limitGb: Number(limitGb) || 0, counts }));
      editing = false;
    } catch (err) {
      toasts.push('danger', err instanceof Error ? err.message : 'Could not save the limit');
    }
  }

  let monthName = $derived(
    status
      ? new Date(`${status.month}-15T12:00:00`).toLocaleDateString([], { month: 'long' })
      : '',
  );
</script>

{#if status}
  <section>
    <h3>Traffic in {monthName}</h3>
    <p>
      About {formatBytes(status.downBytes)} down and {formatBytes(status.upBytes)} up, for transfers only.
    </p>
    {#if status.percent !== null}
      <div
        class="track"
        class:warning={status.percent >= 80}
        class:danger={status.percent >= 100}
        role="img"
        aria-label={`${status.percent}% of the monthly limit`}
      >
        <span style:width={`${Math.min(100, status.percent)}%`}></span>
      </div>
      <p>{formatBytes(status.countedBytes)} of {status.limitGb} GB ({status.percent}%)</p>
    {/if}
    {#if editing}
      <form onsubmit={save}>
        <label>
          Monthly limit in GB, 0 for none
          <input type="number" min="0" max="1000000" step="any" bind:value={limitGb} />
        </label>
        <label>
          My host counts
          <select bind:value={counts}>
            <option value="both">Both directions</option>
            <option value="up">Uploads only</option>
            <option value="down">Downloads only</option>
          </select>
        </label>
        <button type="submit" class="primary">Save</button>
      </form>
    {:else}
      <button type="button" class="secondary" onclick={() => (editing = true)}>
        {status.limitGb > 0 ? 'Change the limit' : 'Set a monthly limit'}
      </button>
    {/if}
  </section>
{/if}

<style>
  section {
    display: grid;
    justify-items: start;
    gap: var(--uw-space-2);
    padding-top: var(--uw-space-3);
    border-top: 1px solid var(--uw-border-subtle);
  }

  h3 {
    font-size: var(--uw-font-size-sm);
  }

  p,
  label {
    color: var(--uw-fg-muted);
    font-size: var(--uw-font-size-xs);
  }

  .track {
    width: 100%;
    height: 0.6rem;
    overflow: hidden;
    background: var(--uw-bg-subtle);
    border-radius: var(--uw-radius-full);
  }

  .track span {
    display: block;
    height: 100%;
    background: var(--uw-brand-solid);
  }

  .warning span {
    background: var(--uw-warning-solid);
  }

  .danger span {
    background: var(--uw-danger-solid);
  }

  form {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: var(--uw-space-3);
  }

  label {
    display: grid;
    gap: var(--uw-space-1);
  }

  input,
  select {
    padding: var(--uw-space-2) var(--uw-space-3);
    background: var(--uw-bg-subtle);
    color: var(--uw-fg-default);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-md);
    font: inherit;
  }
</style>
