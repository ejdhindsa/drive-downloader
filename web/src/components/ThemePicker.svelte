<script lang="ts">
  import { palettes } from '@unwreck/core/theme';
  import { MODES, theme } from '../stores/theme.svelte';
</script>

<fieldset>
  <legend>Theme</legend>
  {#each palettes as { name, light, dark, brand } (name)}
    <label class:selected={theme.palette === name}>
      <input
        type="radio"
        name="palette"
        value={name}
        checked={theme.palette === name}
        onchange={() => theme.selectPalette(name)}
      />
      <span class="swatches" aria-hidden="true">
        <span style:background={brand.light}></span>
        <span style:background={brand.dark}></span>
      </span>
      <span>
        {light}
        <small>{dark} in dark mode</small>
      </span>
    </label>
  {/each}
</fieldset>

<fieldset>
  <legend>Mode</legend>
  {#each MODES as { id, label } (id)}
    <label class:selected={theme.mode === id}>
      <input
        type="radio"
        name="mode"
        value={id}
        checked={theme.mode === id}
        onchange={() => theme.selectMode(id)}
      />
      {label}
    </label>
  {/each}
</fieldset>

<style>
  fieldset {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(7.5rem, 1fr));
    gap: var(--uw-space-2);
    margin: 0;
    padding: 0;
    border: 0;
  }

  fieldset + fieldset {
    margin-top: var(--uw-space-4);
  }

  legend {
    margin-bottom: var(--uw-space-2);
    font-size: var(--uw-font-size-sm);
    font-weight: var(--uw-font-weight-semibold);
  }

  label {
    display: grid;
    gap: var(--uw-space-2);
    padding: var(--uw-space-2);
    background: var(--uw-bg-subtle);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-md);
    font-size: var(--uw-font-size-xs);
    text-align: center;
    cursor: pointer;
  }

  label.selected {
    border-color: var(--uw-brand-solid);
    color: var(--uw-brand-fg);
    font-weight: var(--uw-font-weight-semibold);
  }

  label:has(:focus-visible) {
    outline: 2px solid var(--uw-focus-ring);
    outline-offset: 2px;
  }

  input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  small {
    display: block;
    color: var(--uw-fg-muted);
    font-weight: var(--uw-font-weight-normal);
  }

  .swatches {
    display: flex;
    height: 1.75rem;
    overflow: hidden;
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-sm);
  }

  .swatches span {
    flex: 1;
  }
</style>
