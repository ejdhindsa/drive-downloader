<script lang="ts">
  import { deletePreset, fetchPresets, savePreset } from '../api/client';
  import type { DestinationPreset, PresetOptions } from '../api/types';
  import { toasts } from '../stores/toasts.svelte';

  interface Props {
    path: string;
    options: PresetOptions;
    onApply: (preset: DestinationPreset) => void;
  }

  let { path, options, onApply }: Props = $props();

  let presets = $state<DestinationPreset[]>([]);
  let naming = $state(false);
  let editing = $state(false);
  let name = $state('');
  let activeId = $state('');

  $effect(() => {
    fetchPresets()
      .then((list) => (presets = list))
      .catch(() => {});
  });

  function apply(preset: DestinationPreset) {
    activeId = preset.id;
    onApply(preset);
  }

  async function save() {
    if (!name.trim()) return;
    try {
      const saved = await savePreset({ name, path, options });
      presets = await fetchPresets();
      activeId = saved.id;
      toasts.push('success', `Saved preset "${saved.name}".`);
      name = '';
      naming = false;
    } catch (err) {
      toasts.push('danger', err instanceof Error ? err.message : 'Could not save the preset');
    }
  }

  async function remove(preset: DestinationPreset) {
    try {
      await deletePreset(preset.id);
      presets = presets.filter((p) => p.id !== preset.id);
      if (presets.length === 0) editing = false;
      toasts.push('info', `Removed preset "${preset.name}".`, {
        label: 'Undo',
        run: async () => {
          await savePreset(preset);
          presets = await fetchPresets();
        },
      });
    } catch (err) {
      toasts.push('danger', err instanceof Error ? err.message : 'Could not remove the preset');
    }
  }
</script>

<div class="presets" role="group" aria-label="Destination presets">
  {#each presets as preset (preset.id)}
    <button
      type="button"
      class:active={activeId === preset.id}
      class:danger={editing}
      title={`${preset.path}/`}
      aria-label={editing ? `Remove preset ${preset.name}` : undefined}
      onclick={() => (editing ? void remove(preset) : apply(preset))}
    >
      {editing ? '× ' : ''}{preset.name}
    </button>
  {/each}

  {#if naming}
    <input
      type="text"
      aria-label="Preset name"
      placeholder={`Name for ${path}/`}
      maxlength="40"
      bind:value={name}
      onkeydown={(event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        void save();
      }}
    />
    <button type="button" class="active" disabled={!name.trim()} onclick={save}>Save</button>
    <button type="button" class="quiet" onclick={() => (naming = false)}>Cancel</button>
  {:else}
    <button type="button" class="quiet" disabled={!path} onclick={() => (naming = true)}>
      + Save as preset
    </button>
    {#if presets.length > 0}
      <button type="button" class="quiet" aria-pressed={editing} onclick={() => (editing = !editing)}>
        {editing ? 'Done' : 'Edit'}
      </button>
    {/if}
  {/if}
</div>

<style>
  .presets {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--uw-space-2);
  }

  button,
  input {
    border: 1px solid var(--uw-border-default);
    background: var(--uw-bg-subtle);
    color: var(--uw-fg-default);
    border-radius: var(--uw-radius-full);
    padding: var(--uw-space-1) var(--uw-space-3);
    font-family: var(--uw-font-sans);
    font-size: var(--uw-font-size-xs);
    font-weight: var(--uw-font-weight-semibold);
  }

  button {
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .active {
    background: var(--uw-brand-bg);
    border-color: var(--uw-brand-border);
    color: var(--uw-brand-fg);
  }

  .danger {
    background: var(--uw-danger-bg);
    border-color: var(--uw-danger-border);
    color: var(--uw-danger-fg);
  }

  .quiet {
    border-style: dashed;
    background: transparent;
    color: var(--uw-fg-muted);
  }
</style>
