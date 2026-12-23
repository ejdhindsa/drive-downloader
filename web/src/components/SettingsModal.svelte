<script lang="ts">
  import Modal from './Modal.svelte';
  import ApiTokenSettings from './settings/ApiTokenSettings.svelte';
  import YtDlpSettings from './settings/YtDlpSettings.svelte';

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  let { open, onClose }: Props = $props();
</script>

<Modal {open} title="Settings" {onClose}>
  <YtDlpSettings />
  <ApiTokenSettings />
</Modal>
