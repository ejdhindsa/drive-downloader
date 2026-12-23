<script lang="ts">
  import { THEMES, theme } from '../stores/theme.svelte';
</script>

<fieldset>
  <legend>Theme</legend>
  {#each THEMES as option (option.id)}
    <label class:selected={theme.current === option.id}>
      <input
        type="radio"
        name="theme"
        value={option.id}
        checked={theme.current === option.id}
        onchange={() => theme.select(option.id)}
      />
      <span class="swatches" aria-hidden="true">
        {#each option.swatches as color (color)}
          <span style:background={color}></span>
        {/each}
      </span>
      {option.label}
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
