<script lang="ts">
  import { fetchHealthReport, runHealthCheck, sendTestAlert } from '../../api/client';
  import type { HealthReport, HealthState } from '../../api/types';
  import { toasts } from '../../stores/toasts.svelte';
  import { transferStore } from '../../stores/transferStore.svelte';

  const LABELS: Record<HealthState, string> = {
    ok: 'OK',
    warning: 'Check',
    failed: 'Problem',
    off: 'Off',
  };

  let report = $state<HealthReport | null>(null);
  let busy = $state(false);

  $effect(() => {
    fetchHealthReport().then(
      (result) => (report = result),
      () => {},
    );
  });

  async function run(action: () => Promise<void>) {
    busy = true;
    try {
      await action();
    } catch (err) {
      toasts.push('danger', err instanceof Error ? err.message : 'The request failed');
    } finally {
      busy = false;
    }
  }

  const check = () =>
    run(async () => {
      report = await runHealthCheck();
    });

  const testAlert = () =>
    run(async () => {
      const { sent, errors } = await sendTestAlert();
      if (sent.length > 0) toasts.push('success', `Sent a test to ${sent.join(', ')}.`);
      if (errors.length > 0) toasts.push('danger', errors.join('. '));
    });
</script>

<section class="settings-section">
  <h3>Health check</h3>
  <div class="settings-row">
    <p>
      Runs once a day, and alerts you when something new breaks.
      {#if report}
        Last run {new Date(report.checkedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.
      {/if}
    </p>
    <div class="settings-actions">
      {#if transferStore.config?.notificationsConfigured}
        <button type="button" class="secondary" disabled={busy} onclick={testAlert}>Test alert</button>
      {/if}
      <button type="button" class="secondary" disabled={busy} onclick={check}>
        {busy ? 'Working...' : 'Check now'}
      </button>
    </div>
  </div>
  {#if report}
    <ul>
      {#each report.checks as item (item.id)}
        <li>
          <span class="state {item.state}">{LABELS[item.state]}</span>
          <strong>{item.name}</strong>
          <span class="detail">{item.detail}</span>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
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
    grid-template-columns: 4.5rem 8rem minmax(0, 1fr);
    align-items: baseline;
    gap: var(--uw-space-1) var(--uw-space-2);
  }

  .detail {
    color: var(--uw-fg-muted);
    overflow-wrap: anywhere;
  }

  .state {
    padding: 0 var(--uw-space-2);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-full);
    color: var(--uw-fg-muted);
    text-align: center;
  }

  .ok {
    color: var(--uw-success-fg);
    background: var(--uw-success-bg);
    border-color: var(--uw-success-border);
  }

  .warning {
    color: var(--uw-warning-fg);
    background: var(--uw-warning-bg);
    border-color: var(--uw-warning-border);
  }

  .failed {
    color: var(--uw-danger-fg);
    background: var(--uw-danger-bg);
    border-color: var(--uw-danger-border);
  }

  @media (max-width: 40rem) {
    li {
      grid-template-columns: 4.5rem minmax(0, 1fr);
    }

    .detail {
      grid-column: 2;
    }
  }
</style>
