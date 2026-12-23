<script lang="ts">
  import { createApiToken, fetchApiTokens, revokeApiToken } from '../../api/client';
  import type { ApiTokenInfo } from '../../api/types';
  import { toasts } from '../../stores/toasts.svelte';

  let tokens = $state<ApiTokenInfo[]>([]);
  let name = $state('');
  let created = $state('');

  $effect(() => {
    void attempt(async () => {
      tokens = await fetchApiTokens();
    });
  });

  async function attempt(action: () => Promise<void>) {
    try {
      await action();
    } catch (err) {
      toasts.push('danger', err instanceof Error ? err.message : 'The request failed');
    }
  }

  function create(event: SubmitEvent) {
    event.preventDefault();
    void attempt(async () => {
      const result = await createApiToken(name);
      tokens = [result.info, ...tokens];
      created = result.token;
      name = '';
    });
  }

  function revoke(token: ApiTokenInfo) {
    void attempt(async () => {
      await revokeApiToken(token.id);
      tokens = tokens.filter((t) => t.id !== token.id);
      toasts.push('info', `Revoked "${token.name}".`);
    });
  }

  function copy() {
    void attempt(async () => {
      await navigator.clipboard.writeText(created);
      toasts.push('success', 'Token copied.');
    });
  }
</script>

<section class="settings-section">
  <h3>API tokens</h3>
  <p class="intro">For the command line tool, the browser extension and the iPhone shortcut. Use one per device.</p>

  <form onsubmit={create}>
    <input
      type="text"
      aria-label="Token name"
      placeholder="Name, such as Laptop"
      maxlength="40"
      bind:value={name}
    />
    <button type="submit" class="secondary" disabled={!name.trim()}>Create</button>
  </form>

  {#if created}
    <div class="created" role="status">
      <span>Copy this now. It is not shown again.</span>
      <code>{created}</code>
      <button type="button" class="primary" onclick={copy}>Copy</button>
    </div>
  {/if}

  {#each tokens as token (token.id)}
    <div class="settings-row">
      <div>
        <strong>{token.name}</strong>
        <p>
          <span class="mono">dd_…{token.hint}</span>,
          {token.lastUsedAt
            ? `last used ${new Date(token.lastUsedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`
            : 'never used'}
        </p>
      </div>
      <button type="button" class="secondary" onclick={() => revoke(token)}>Revoke</button>
    </div>
  {/each}
</section>

<style>
  .intro {
    color: var(--uw-fg-muted);
    font-size: var(--uw-font-size-xs);
  }

  form {
    display: flex;
    gap: var(--uw-space-2);
  }

  input {
    flex: 1;
    min-width: 0;
    padding: var(--uw-space-2) var(--uw-space-3);
    background: var(--uw-bg-subtle);
    color: var(--uw-fg-default);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-md);
    font-size: var(--uw-font-size-xs);
  }

  .created {
    display: grid;
    gap: var(--uw-space-2);
    justify-items: start;
    padding: var(--uw-space-3);
    background: var(--uw-success-bg);
    border: 1px solid var(--uw-success-border);
    border-radius: var(--uw-radius-md);
    color: var(--uw-success-fg);
    font-size: var(--uw-font-size-xs);
  }

  .created code {
    overflow-wrap: anywhere;
    user-select: all;
  }
</style>
