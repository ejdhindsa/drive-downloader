<script lang="ts">
  import { prefs, setPref } from '../stores/prefs.svelte';
  import Modal from './Modal.svelte';
  import ThemePicker from './ThemePicker.svelte';
  import ToggleRow from './ToggleRow.svelte';
  import ApiTokenSettings from './settings/ApiTokenSettings.svelte';
  import YtDlpSettings from './settings/YtDlpSettings.svelte';

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  let { open, onClose }: Props = $props();
</script>

<Modal {open} title="Settings" {onClose}>
  <section class="settings-section">
    <h3>Appearance</h3>
    <ThemePicker />
    <ToggleRow
      label="Fox"
      hint="Sleeps when idle, runs during transfers"
      checked={prefs.fox}
      onChange={(on) => setPref('fox', on)}
    />
  </section>
  <YtDlpSettings />
  <ApiTokenSettings />
</Modal>
