<script lang="ts">
  import {
    fetchYtDlpStatus,
    removeYtDlpCookies,
    updateYtDlp,
    uploadYtDlpCookies,
  } from '../../api/client';
  import type { YtDlpStatus } from '../../api/types';
  import { toasts } from '../../stores/toasts.svelte';

  let status = $state<YtDlpStatus | null>(null);
  let busy = $state(false);
  let updating = $state(false);
  let fileInput = $state<HTMLInputElement | null>(null);

  $effect(() => {
    void run(async () => {
      status = await fetchYtDlpStatus();
    });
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

  function handleFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    void run(async () => {
      const result = await uploadYtDlpCookies(await file.text());
      if (status) status = { ...status, ...result };
      toasts.push('success', 'Cookies saved. Retry the video now.');
    });
    input.value = '';
  }

  function handleUpdate() {
    updating = true;
    void run(async () => {
      const before = status?.version;
      status = await updateYtDlp();
      toasts.push(
        'success',
        status.version === before
          ? `yt-dlp ${status.version} is already the latest.`
          : `Updated yt-dlp to ${status.version}.`,
      );
    }).finally(() => (updating = false));
  }

  function handleRemove() {
    void run(async () => {
      const result = await removeYtDlpCookies();
      if (status) status = { ...status, ...result };
    });
  }
</script>

<section class="settings-section">
  <h3>yt-dlp</h3>
  <div class="settings-row">
    <div>
      <strong>Version</strong>
      <p>
        {#if status?.available}
          <span class="mono">{status.version}</span>, {status.source === 'updated'
            ? 'installed by an update'
            : 'built into the image'}. Update when a site stops working.
        {:else if status}
          Not installed on this server.
        {/if}
      </p>
    </div>
    <button type="button" class="secondary" disabled={busy} onclick={handleUpdate}>
      {updating ? 'Updating...' : 'Update'}
    </button>
  </div>
  <div class="settings-row">
    <div>
      <strong>Browser cookies</strong>
      <p>
        YouTube often asks servers to prove they are not bots. Export a <code>cookies.txt</code> from a
        browser where you are signed in and upload it here. A spare account is safer than your main one.
      </p>
      <p class="state">{status?.cookies ? 'Cookies are set.' : 'No cookies set.'}</p>
    </div>
    <div class="settings-actions">
      <button type="button" class="secondary" disabled={busy} onclick={() => fileInput?.click()}>
        {status?.cookies ? 'Replace' : 'Upload'}
      </button>
      {#if status?.cookies}
        <button type="button" class="secondary" disabled={busy} onclick={handleRemove}>Remove</button>
      {/if}
      <input
        bind:this={fileInput}
        type="file"
        accept=".txt,text/plain"
        aria-label="cookies.txt file"
        hidden
        onchange={handleFile}
      />
    </div>
  </div>
</section>
