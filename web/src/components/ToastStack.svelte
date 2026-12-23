<script lang="ts">
  import { toasts } from '../stores/toasts.svelte';

  let stack = $state<HTMLDivElement | null>(null);

  // A popover opened after a modal dialog sits above it, so toasts stay visible there.
  $effect(() => {
    if (!stack || toasts.items.length === 0) return;
    if (stack.matches(':popover-open')) stack.hidePopover();
    stack.showPopover();
  });
</script>

{#if toasts.items.length > 0}
  <div class="toast-stack" popover="manual" role="status" aria-live="polite" bind:this={stack}>
    {#each toasts.items as toast (toast.id)}
      <div class="toast variant-{toast.variant}">
        <span class="toast-msg">{toast.message}</span>
        {#if toast.action}
          <button type="button" class="toast-action" onclick={() => toasts.runAction(toast)}>
            {toast.action.label}
          </button>
        {/if}
        <button
          type="button"
          class="dismiss"
          aria-label="Dismiss notification"
          onclick={() => toasts.dismiss(toast.id)}
        >
          ×
        </button>
      </div>
    {/each}
  </div>
{/if}

<style>
  .toast-stack {
    position: fixed;
    inset: auto;
    margin: 0;
    padding: 0;
    border: 0;
    overflow: visible;
    background: none;
    right: var(--uw-space-5);
    bottom: var(--uw-space-5);
    z-index: var(--uw-z-toast);
    display: flex;
    flex-direction: column;
    gap: var(--uw-space-2);
    max-width: min(24rem, calc(100vw - 2rem));
  }

  .toast {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--uw-space-3);
    padding: var(--uw-space-3) var(--uw-space-4);
    border-radius: var(--uw-radius-lg);
    border: 1px solid var(--uw-border-default);
    background: var(--uw-bg-surface);
    color: var(--uw-fg-default);
    font-size: var(--uw-font-size-sm);
    box-shadow: var(--uw-shadow-lg);
  }

  .toast.variant-success {
    background: var(--uw-success-bg);
    border-color: var(--uw-success-border);
    color: var(--uw-success-fg);
  }

  .toast.variant-danger {
    background: var(--uw-danger-bg);
    border-color: var(--uw-danger-border);
    color: var(--uw-danger-fg);
  }

  .toast.variant-info {
    background: var(--uw-info-bg);
    border-color: var(--uw-info-border);
    color: var(--uw-info-fg);
  }

  .toast-msg {
    word-break: break-word;
  }

  .toast-action {
    flex-shrink: 0;
    border: 1px solid currentColor;
    border-radius: var(--uw-radius-md);
    padding: var(--uw-space-1) var(--uw-space-3);
    background: transparent;
    color: inherit;
    font: inherit;
    font-weight: var(--uw-font-weight-bold);
    cursor: pointer;
  }

  .dismiss {
    border: 0;
    background: transparent;
    color: inherit;
    font-size: var(--uw-font-size-lg);
    line-height: var(--uw-line-height-none);
    padding: 0 var(--uw-space-1);
    cursor: pointer;
    opacity: 0.75;
  }

  .dismiss:hover {
    opacity: 1;
  }

  @media (max-width: 40rem) {
    .toast-stack {
      right: var(--uw-space-3);
      bottom: calc(4.75rem + env(safe-area-inset-bottom));
      left: var(--uw-space-3);
      max-width: none;
    }
  }
</style>
