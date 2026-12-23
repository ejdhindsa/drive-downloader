<script lang="ts">
  interface Props {
    label: string;
    hint: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
  }

  let { label, hint, checked, onChange }: Props = $props();
</script>

<label class="settings-row">
  <span>
    <strong>{label}</strong>
    <small>{hint}</small>
  </span>
  <input
    type="checkbox"
    role="switch"
    {checked}
    onchange={(event) => onChange(event.currentTarget.checked)}
  />
</label>

<style>
  label {
    cursor: pointer;
  }

  small {
    display: block;
    color: var(--uw-fg-muted);
    font-size: var(--uw-font-size-xs);
  }

  input {
    width: 1.25rem;
    height: 1.25rem;
    accent-color: var(--uw-brand-solid);
  }
</style>
