<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    open: boolean;
    title: string;
    onClose: () => void;
    busy?: boolean;
    width?: string;
    subtitle?: Snippet;
    children: Snippet;
    footer?: Snippet;
  }

  let {
    open,
    title,
    onClose,
    busy = false,
    width = '40rem',
    subtitle,
    children,
    footer,
  }: Props = $props();

  const titleId = $props.id();
  let dialog = $state<HTMLDialogElement | null>(null);

  // showModal() gives the focus trap, the inert page behind it and focus return on close.
  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  });

  function requestClose() {
    if (!busy) onClose();
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby={titleId}
  style:--modal-width={width}
  oncancel={(event) => {
    event.preventDefault();
    requestClose();
  }}
  onclose={() => {
    if (open) onClose();
  }}
  onmousedown={(event) => {
    if (event.target === dialog) requestClose();
  }}
>
  {#if open}
    <div class="modal-card">
      <div class="modal-head">
        <div class="modal-titles">
          <h2 id={titleId}>{title}</h2>
          {@render subtitle?.()}
        </div>
        <button type="button" class="close-btn" disabled={busy} onclick={requestClose}>Close</button>
      </div>
      <div class="modal-body">{@render children()}</div>
      {#if footer}
        <div class="modal-foot">{@render footer()}</div>
      {/if}
    </div>
  {/if}
</dialog>

<style>
  dialog {
    width: min(var(--modal-width), calc(100vw - 2rem));
    max-width: none;
    max-height: min(88dvh, 52rem);
    margin: auto;
    padding: 0;
    overflow: hidden;
    color: var(--uw-fg-default);
    background: var(--uw-bg-surface);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-xl);
    box-shadow: var(--uw-shadow-lg);
  }

  dialog::backdrop {
    background: color-mix(in oklch, var(--uw-bg-canvas) 68%, transparent);
    backdrop-filter: blur(4px);
  }

  :global(html:has(dialog[open])) {
    overflow: hidden;
  }

  .modal-card {
    display: flex;
    flex-direction: column;
    gap: var(--uw-space-4);
    max-height: inherit;
    padding: var(--uw-space-5);
  }

  .modal-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--uw-space-3);
  }

  .modal-titles {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--uw-space-1) var(--uw-space-2);
    min-width: 0;
  }

  h2 {
    font-size: var(--uw-font-size-lg);
    font-weight: var(--uw-font-weight-bold);
  }

  .modal-body {
    display: flex;
    flex-direction: column;
    gap: var(--uw-space-3);
    min-height: 0;
    overflow-y: auto;
  }

  .modal-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--uw-space-2);
  }

  .close-btn {
    flex-shrink: 0;
    border: 1px solid var(--uw-border-default);
    background: var(--uw-bg-subtle);
    color: var(--uw-fg-default);
    border-radius: var(--uw-radius-md);
    padding: var(--uw-space-1) var(--uw-space-3);
    font-family: var(--uw-font-sans);
    font-size: var(--uw-font-size-xs);
    font-weight: var(--uw-font-weight-semibold);
    cursor: pointer;
  }

  .close-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  @media (max-width: 40rem) {
    dialog {
      width: 100vw;
      max-height: 92dvh;
      margin: auto 0 0;
      border-radius: var(--uw-radius-xl) var(--uw-radius-xl) 0 0;
    }

    .modal-card {
      padding: var(--uw-space-4);
    }
  }
</style>
