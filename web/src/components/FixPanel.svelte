<script lang="ts">
  import type { Job, RetryFix } from '../api/types';
  import { formatDayTime } from '../utils/format';

  interface Props {
    job: Job;
    disabled: boolean;
    onFix: (fix: RetryFix) => void;
  }

  let { job, disabled, onFix }: Props = $props();
  let password = $state('');

  const FIXES: Record<string, Array<{ label: string; fix: RetryFix }>> = {
    'archive-password': [{ label: 'Upload the archive as it is', fix: { keepArchive: true } }],
    'archive-unsafe': [{ label: 'Upload the archive as it is', fix: { keepArchive: true } }],
    'archive-damaged': [{ label: 'Upload the archive as it is', fix: { keepArchive: true } }],
    'already-exists': [
      { label: 'Keep both', fix: { conflictPolicy: 'rename' } },
      { label: 'Overwrite', fix: { conflictPolicy: 'overwrite' } },
    ],
    'risky-files': [
      { label: 'Leave them out', fix: { removePrograms: true } },
      { label: 'Upload everything', fix: { acceptWarnings: true } },
    ],
    'web-page': [{ label: 'Upload it anyway', fix: { acceptWarnings: true } }],
    'broken-video': [{ label: 'Upload it anyway', fix: { acceptWarnings: true } }],
    'short-video': [{ label: 'Upload it anyway', fix: { acceptWarnings: true } }],
  };
  /** A plain Retry already fetches these again. */
  const RETRY_DOWNLOADS = new Set(['web-page', 'human-check', 'broken-video', 'archive-damaged']);

  let code = $derived(job.errorInfo?.code ?? '');
  let needsPassword = $derived(code === 'archive-password');
  let fixes = $derived([
    ...(FIXES[code] ?? []).filter(({ fix }) => job.keptUntil || !fix.acceptWarnings),
    ...(job.keptUntil && job.origin !== 'upload' && !RETRY_DOWNLOADS.has(code)
      ? [{ label: 'Download again', fix: { downloadAgain: true } }]
      : []),
  ]);
</script>

{#if fixes.length > 0 || job.keptUntil}
  <div class="fix">
    {#if needsPassword}
      <form
        onsubmit={(event) => {
          event.preventDefault();
          onFix({ archivePassword: password });
        }}
      >
        <input
          type="password"
          autocomplete="off"
          aria-label="Archive password"
          placeholder="Archive password"
          bind:value={password}
        />
        <button type="submit" class="primary" disabled={disabled || !password}>Extract</button>
      </form>
    {/if}
    {#each fixes as { label, fix } (label)}
      <button type="button" class="secondary" {disabled} onclick={() => onFix(fix)}>{label}</button>
    {/each}
    {#if job.keptUntil}
      <small>
        The files stay on the server until {formatDayTime(job.keptUntil)}.
      </small>
    {/if}
  </div>
{/if}

<style>
  .fix,
  form {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--uw-space-2);
  }

  form {
    flex: 1 1 100%;
  }

  input {
    flex: 1 1 10rem;
    min-width: 0;
    max-width: 20rem;
    padding: var(--uw-space-2) var(--uw-space-3);
    background: var(--uw-bg-surface);
    color: var(--uw-fg-default);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-md);
    font-size: var(--uw-font-size-xs);
  }

  small {
    flex: 1 1 100%;
    color: var(--uw-fg-muted);
    font-size: var(--uw-font-size-xs);
  }
</style>
