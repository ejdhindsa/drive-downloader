<script lang="ts">
  import { type LogVoice, prefs, setPref } from '../stores/prefs.svelte';
  import { playOutcomeSound, throwConfetti } from '../utils/celebrate';
  import { LOG_VOICES } from '../utils/logVoices';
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
    <ToggleRow
      label="Sounds"
      hint="A chime when a transfer finishes, a low note when one fails"
      checked={prefs.sounds}
      onChange={(on) => {
        setPref('sounds', on);
        if (on) void playOutcomeSound('completed');
      }}
    />
    <ToggleRow
      label="Confetti"
      hint="Thrown when a transfer finishes, unless your system reduces motion"
      checked={prefs.confetti}
      onChange={(on) => {
        setPref('confetti', on);
        if (on) throwConfetti();
      }}
    />
    <label class="settings-row">
      <span>
        <strong>Log voice</strong>
        <small>Who narrates the job logs. Copied logs stay plain.</small>
      </span>
      <select
        value={prefs.logVoice}
        onchange={(event) => setPref('logVoice', event.currentTarget.value as LogVoice)}
      >
        {#each LOG_VOICES as voice (voice.id)}
          <option value={voice.id}>{voice.label}</option>
        {/each}
      </select>
    </label>
  </section>
  <YtDlpSettings />
  <ApiTokenSettings />
</Modal>
