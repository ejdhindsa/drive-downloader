<script lang="ts">
  import { createApiToken, fetchPresets } from '../../api/client';
  import type { DestinationPreset } from '../../api/types';
  import { toasts } from '../../stores/toasts.svelte';

  let presets = $state<DestinationPreset[]>([]);
  let presetName = $state('');
  let token = $state('');

  const address = `${window.location.origin}/api/ext/share`;

  $effect(() => {
    fetchPresets().then(
      (list) => {
        presets = list;
        presetName = list[0]?.name ?? '';
      },
      () => {},
    );
  });

  async function createToken() {
    try {
      token = (await createApiToken('iPhone')).token;
    } catch (err) {
      toasts.push('danger', err instanceof Error ? err.message : 'Could not create a token');
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toasts.push('success', 'Copied.');
    } catch {
      toasts.push('info', 'Hold the text to copy it.');
    }
  }
</script>

{#snippet value(text: string)}
  <button type="button" class="value" title="Copy" onclick={() => copy(text)}>
    <code>{text}</code>
  </button>
{/snippet}

<section class="settings-section">
  <h3>iPhone share button</h3>
  <details>
    <summary>Send links from the share sheet of any app. Set it up once, in about five minutes.</summary>
    {#if presets.length === 0}
      <p>Save a destination preset first. The shortcut sends every link to that preset.</p>
    {:else}
      <p>Open this page on the iPhone. Tap a value to copy it.</p>
      {#if presets.length > 1}
        <label>
          Send links to
          <select bind:value={presetName}>
            {#each presets as preset (preset.id)}
              <option value={preset.name}>{preset.name}</option>
            {/each}
          </select>
        </label>
      {/if}
      <ol>
        <li>
          In the Shortcuts app, create a shortcut called <strong>Send to Drive</strong>. In its
          details, turn on <strong>Show in Share Sheet</strong>.
        </li>
        <li>
          Add <strong>Get Contents of URL</strong> with this address: {@render value(address)}
        </li>
        <li>Show more, and set the method to <strong>POST</strong>.</li>
        <li>
          Add a header. Key: {@render value('Authorization')} Value:
          {#if token}
            {@render value(`Bearer ${token}`)} It is not shown again.
          {:else}
            <button type="button" class="secondary" onclick={createToken}>Create the value</button>
          {/if}
        </li>
        <li>
          Set the request body to <strong>JSON</strong> and add two text fields. {@render value('text')}
          is the <strong>Shortcut Input</strong>, and {@render value('preset')} is
          {@render value(presetName)}
        </li>
        <li>
          Add <strong>Show Notification</strong> with <strong>Contents of URL</strong>, so you see what
          was sent.
        </li>
      </ol>
    {/if}
  </details>
</section>

<style>
  details,
  p,
  label {
    font-size: var(--uw-font-size-xs);
  }

  summary {
    color: var(--uw-fg-muted);
    cursor: pointer;
  }

  p,
  label {
    display: block;
    margin-top: var(--uw-space-3);
  }

  select {
    padding: var(--uw-space-1) var(--uw-space-2);
    background: var(--uw-bg-subtle);
    color: var(--uw-fg-default);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-md);
  }

  ol {
    display: grid;
    gap: var(--uw-space-3);
    margin: var(--uw-space-3) 0 0;
    padding-left: var(--uw-space-5);
    line-height: 1.7;
  }

  .value {
    max-width: 100%;
    padding: 0 var(--uw-space-1);
    background: var(--uw-bg-subtle);
    color: var(--uw-brand-fg);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-sm);
    font: inherit;
    text-align: left;
    overflow-wrap: anywhere;
    cursor: copy;
    user-select: text;
  }
</style>
