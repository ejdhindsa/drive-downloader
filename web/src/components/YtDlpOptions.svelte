<script lang="ts">
  import type { YtDlpFormat, YtDlpOptions } from '../api/types';

  interface Props {
    format: YtDlpFormat;
    options: YtDlpOptions;
    available: boolean;
    disabled?: boolean;
  }

  let {
    format = $bindable(),
    options = $bindable(),
    available,
    disabled = false,
  }: Props = $props();

  const PRESETS: Array<{ id: YtDlpFormat; label: string }> = [
    { id: 'best-mp4', label: 'Best MP4' },
    { id: 'best', label: 'Best quality' },
    { id: '2160p', label: '4K' },
    { id: '1440p', label: '1440p' },
    { id: '1080p', label: '1080p' },
    { id: '720p', label: '720p' },
    { id: 'audio-mp3', label: 'MP3' },
    { id: 'audio-m4a', label: 'M4A' },
    { id: 'audio-opus', label: 'Opus' },
  ];

  let isAudio = $derived(format.startsWith('audio-'));
</script>

<fieldset class="ytdlp-box" {disabled}>
  <legend>Video / Audio (yt-dlp)</legend>
  {#if !available}
    <span class="warn">yt-dlp is not installed on the server</span>
  {:else if disabled}
    <span class="warn">Requires Staged mode</span>
  {/if}

  <div class="chips" role="group" aria-label="Quality">
    {#each PRESETS as preset (preset.id)}
      <button
        type="button"
        class:selected={format === preset.id}
        aria-pressed={format === preset.id}
        onclick={() => (format = preset.id)}
      >
        {preset.label}
      </button>
    {/each}
  </div>

  <div class="extras">
    {#if !isAudio}
      <label>
        <input type="checkbox" bind:checked={options.subtitles} />
        Subtitles
      </label>
      {#if options.subtitles}
        <input
          class="lang mono"
          type="text"
          aria-label="Subtitle language code"
          placeholder="en"
          bind:value={options.subtitleLanguage}
        />
      {/if}
    {/if}
    <label>
      <input type="checkbox" bind:checked={options.metadata} />
      Embed chapters, tags and cover
    </label>
    <label>
      <input type="checkbox" bind:checked={options.removeSponsors} />
      Cut out sponsors
    </label>
  </div>
</fieldset>

<style>
  .ytdlp-box {
    display: grid;
    gap: var(--uw-space-3);
    min-width: 0;
    margin: 0;
    padding: var(--uw-space-3);
    background: var(--uw-bg-subtle);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-lg);
  }

  legend {
    padding: 0 var(--uw-space-1);
    color: var(--uw-fg-muted);
    font-size: var(--uw-font-size-xs);
    font-weight: var(--uw-font-weight-semibold);
  }

  .warn {
    color: var(--uw-warning-fg);
    font-size: var(--uw-font-size-xs);
  }

  .chips,
  .extras {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--uw-space-2);
  }

  .extras {
    gap: var(--uw-space-2) var(--uw-space-4);
  }

  .chips button {
    border: 1px solid var(--uw-border-default);
    background: var(--uw-bg-surface);
    color: var(--uw-fg-default);
    border-radius: var(--uw-radius-full);
    padding: var(--uw-space-1) var(--uw-space-3);
    font-family: var(--uw-font-sans);
    font-size: var(--uw-font-size-xs);
    font-weight: var(--uw-font-weight-semibold);
    cursor: pointer;
  }

  .chips button.selected {
    background: var(--uw-brand-bg);
    border-color: var(--uw-brand-solid);
    color: var(--uw-brand-fg);
  }

  .extras label {
    display: inline-flex;
    align-items: center;
    gap: var(--uw-space-2);
    font-size: var(--uw-font-size-xs);
    cursor: pointer;
  }

  .extras input[type='checkbox'] {
    accent-color: var(--uw-brand-solid);
  }

  .lang {
    width: 4.5rem;
    padding: var(--uw-space-1) var(--uw-space-2);
    background: var(--uw-bg-surface);
    color: var(--uw-fg-default);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-sm);
    font-size: var(--uw-font-size-xs);
  }

  fieldset:disabled {
    opacity: 0.6;
  }
</style>
