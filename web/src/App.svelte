<script lang="ts">
  import Header from './components/Header.svelte';
  import JobQueue from './components/JobQueue.svelte';
  import ToastStack from './components/ToastStack.svelte';
  import TransferComposer from './components/TransferComposer.svelte';
  import { transferStore } from './stores/transferStore.svelte';

  type PhoneView = 'new' | 'queue';
  let phoneView = $state<PhoneView>('new');

  $effect(() => {
    return transferStore.start();
  });

  $effect(() => {
    document.title = transferStore.tabTitle;
  });

  function show(view: PhoneView) {
    phoneView = view;
    window.scrollTo({ top: 0 });
  }
</script>

<div class="shell">
  <Header />

  <main class="workspace" data-phone-view={phoneView}>
    <div class="pane-new"><TransferComposer onQueued={() => show('queue')} /></div>
    <div class="pane-queue"><JobQueue /></div>
  </main>
</div>

<nav class="phone-nav" aria-label="Views">
  <button type="button" aria-pressed={phoneView === 'new'} onclick={() => show('new')}>New</button>
  <button type="button" aria-pressed={phoneView === 'queue'} onclick={() => show('queue')}>
    Queue
    {#if transferStore.activeCount > 0}<span>{transferStore.activeCount}</span>{/if}
  </button>
</nav>

<ToastStack />

<style>
  .shell {
    max-width: 82rem;
    margin: 0 auto;
    padding: var(--uw-space-6) var(--uw-space-4) var(--uw-space-12);
  }

  .workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
    gap: var(--uw-space-5);
    margin-top: var(--uw-space-6);
    align-items: start;
  }

  .phone-nav {
    display: none;
  }

  @media (max-width: 60rem) {
    .workspace {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  @media (max-width: 40rem) {
    .shell {
      padding: var(--uw-space-3) var(--uw-space-3) calc(5rem + env(safe-area-inset-bottom));
    }

    .workspace {
      margin-top: var(--uw-space-3);
    }

    .workspace[data-phone-view='new'] .pane-queue,
    .workspace[data-phone-view='queue'] .pane-new {
      display: none;
    }

    .phone-nav {
      position: fixed;
      inset: auto 0 0;
      z-index: 20;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--uw-space-2);
      padding: var(--uw-space-2) var(--uw-space-3)
        calc(var(--uw-space-2) + env(safe-area-inset-bottom));
      background: var(--uw-bg-surface);
      border-top: 1px solid var(--uw-border-default);
    }

    .phone-nav button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: var(--uw-space-2);
      min-height: 2.75rem;
      background: transparent;
      color: var(--uw-fg-muted);
      border: 1px solid transparent;
      border-radius: var(--uw-radius-md);
      font: inherit;
      font-weight: var(--uw-font-weight-semibold);
    }

    .phone-nav button[aria-pressed='true'] {
      background: var(--uw-brand-bg);
      border-color: var(--uw-brand-border);
      color: var(--uw-brand-fg);
    }

    .phone-nav span {
      min-width: 1.4rem;
      padding: 0 var(--uw-space-1);
      background: var(--uw-brand-solid);
      color: var(--uw-brand-on-solid);
      border-radius: var(--uw-radius-full);
      font-size: var(--uw-font-size-xs);
    }
  }
</style>
