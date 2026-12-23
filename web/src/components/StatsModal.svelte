<script lang="ts">
  import { fetchLifetimeStats } from '../api/client';
  import type { LifetimeStats } from '../api/types';
  import { formatBytes, formatSpeed } from '../utils/format';
  import Modal from './Modal.svelte';
  import TrafficMeter from './TrafficMeter.svelte';
  import YearReview from './YearReview.svelte';

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  let { open, onClose }: Props = $props();
  let stats = $state<LifetimeStats | null>(null);
  let failed = $state(false);

  $effect(() => {
    if (!open) return;
    failed = false;
    fetchLifetimeStats()
      .then((result) => (stats = result))
      .catch(() => (failed = true));
  });

  const formatDate = (iso: string) => new Date(iso).toLocaleDateString([], { dateStyle: 'medium' });

  let records = $derived(
    stats
      ? [
          stats.largest && {
            label: 'Biggest download',
            value: formatBytes(stats.largest.bytes),
            detail: stats.largest.filename,
          },
          stats.fastest && {
            label: 'Fastest download',
            value: formatSpeed(stats.fastest.bytesPerSec),
            detail: stats.fastest.filename,
          },
          stats.busiestDay && {
            label: 'Busiest day',
            value: `${stats.busiestDay.transfers} transfers`,
            detail: formatDate(`${stats.busiestDay.date}T12:00:00`),
          },
        ].filter((record) => record !== null)
      : [],
  );
  let topBytes = $derived(Math.max(1, ...(stats?.hosters.map((h) => h.bytes) ?? [])));
</script>

<Modal {open} title="Lifetime stats" width="36rem" {onClose}>
  {#if failed}
    <p>Could not load the stats. Try again in a moment.</p>
  {:else if stats && stats.transfers === 0}
    <p>Nothing here yet. Finish a transfer and it will count from then on.</p>
  {:else if stats}
    <div class="totals">
      <div>
        <strong>{formatBytes(stats.bytes)}</strong>
        <span>moved to Drive since {formatDate(stats.firstAt ?? '')}</span>
      </div>
      <div>
        <strong>{stats.transfers.toLocaleString()}</strong>
        <span>
          {stats.transfers === 1 ? 'transfer' : 'transfers'}, {stats.last30Days.transfers} in the last
          30 days
        </span>
      </div>
    </div>

    <dl>
      {#each records as record (record.label)}
        <div>
          <dt>{record.label}</dt>
          <dd><strong>{record.value}</strong> <span>{record.detail}</span></dd>
        </div>
      {/each}
    </dl>

    <h3>Where it came from</h3>
    <ul>
      {#each stats.hosters as hoster (hoster.name)}
        <li>
          <span class="name">{hoster.name}</span>
          <span class="track" aria-hidden="true">
            <span style:width={`${Math.max(1, (hoster.bytes / topBytes) * 100)}%`}></span>
          </span>
          <span class="mono amount">{formatBytes(hoster.bytes)}</span>
        </li>
      {/each}
    </ul>
    <YearReview />
  {/if}
  <TrafficMeter />
</Modal>

<style>
  .totals {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
    gap: var(--uw-space-3);
  }

  .totals strong {
    display: block;
    color: var(--uw-brand-fg);
    font-size: 2rem;
    line-height: 1.2;
  }

  .totals span,
  dt,
  dd span,
  p {
    color: var(--uw-fg-muted);
    font-size: var(--uw-font-size-xs);
  }

  dl {
    display: grid;
    gap: var(--uw-space-2);
    margin: 0;
    padding: var(--uw-space-3) 0;
    border-block: 1px solid var(--uw-border-subtle);
  }

  dl > div {
    display: grid;
    grid-template-columns: 9rem minmax(0, 1fr);
    align-items: baseline;
    gap: var(--uw-space-2);
  }

  dd {
    margin: 0;
    font-size: var(--uw-font-size-sm);
    overflow-wrap: anywhere;
  }

  h3 {
    font-size: var(--uw-font-size-sm);
  }

  ul {
    display: grid;
    gap: var(--uw-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: var(--uw-font-size-xs);
  }

  li {
    display: grid;
    grid-template-columns: 7rem minmax(0, 1fr) 5.5rem;
    align-items: center;
    gap: var(--uw-space-3);
  }

  .track {
    height: 0.6rem;
    background: var(--uw-bg-subtle);
    border-radius: var(--uw-radius-full);
    overflow: hidden;
  }

  .track span {
    display: block;
    height: 100%;
    background: var(--uw-brand-solid);
  }

  .amount {
    text-align: right;
  }
</style>
