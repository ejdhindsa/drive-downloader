<script lang="ts">
  import { prefs } from '../stores/prefs.svelte';
  import { transferStore } from '../stores/transferStore.svelte';
  import { pickOutfit } from '../utils/foxOutfits';

  const REACTION_MS = 8000;
  const LABELS = {
    run: 'The fox is running: transfers in progress',
    happy: 'The fox is happy: a transfer finished',
    sad: 'The fox is sad: a transfer failed',
    sleep: 'The fox is asleep: nothing to do',
  };

  let reacting = $state(false);

  $effect(() => {
    if (!transferStore.lastOutcome) return;
    reacting = true;
    const timer = setTimeout(() => (reacting = false), REACTION_MS);
    return () => clearTimeout(timer);
  });

  let mood = $derived.by<keyof typeof LABELS>(() => {
    if (reacting && transferStore.lastOutcome) {
      return transferStore.lastOutcome.status === 'completed' ? 'happy' : 'sad';
    }
    return transferStore.isTransferring ? 'run' : 'sleep';
  });
  let outfit = $derived(pickOutfit(prefs.outfit, transferStore.lifetime));
</script>

{#snippet clothes()}
  {#if outfit === 'scarf'}
    <path class="red" d="M41 21.5q5.500 5.500 12 4.800l.4 3q-8 1.200-13.400-4.300Z" />
    <path class="red" d="m43 25 3.200 1.600L44.500 34l-3.500-1.200Z" />
  {:else if outfit === 'glasses'}
    <g class="frame">
      <circle cx="52" cy="18" r="2.900" />
      <circle cx="58.600" cy="18.800" r="2.500" />
      <path d="M54.900 18.300h1.300M49.200 17.400 44 16" />
    </g>
  {:else if outfit === 'hat'}
    <path class="dark" d="M44.500 11.800 45.300 1h8.400l.8 10.800Z" />
    <path class="red" d="m44.700 9.200-.2 2.600h10l-.2-2.600Z" />
    <rect class="dark" x="41.500" y="11.600" width="16" height="1.900" rx=".9" />
  {:else if outfit === 'crown'}
    <path class="gold" d="M44 13 43 4.500l3.700 3.300L49.500 3l2.800 4.800L56 4.500 55 13Z" />
  {:else if outfit === 'santa'}
    <path class="red" d="M44 12Q45 2.500 54 4q6 1.500 7 7-4-3-6.500-1L55 12Z" />
    <rect class="cream" x="42.500" y="11" width="14" height="3" rx="1.500" />
    <circle class="cream" cx="61.200" cy="11.800" r="1.900" />
  {/if}
{/snippet}

<svg class="fox {mood}" viewBox="0 0 66 42" role="img" aria-label={LABELS[mood]}>
  {#if mood === 'sleep'}
    <ellipse class="fur" cx="30" cy="28" rx="18" ry="9.5" />
    <path class="fur" d="M36 24 38 14l5 4.5h5L53 14l.6 9L57 28c-5 5-15 5-19 1Z" />
    <path class="cream" d="M46 28c4-2 8-2 11 0-3 3.4-8 4.2-12 3Z" />
    <path class="line" d="M42 25q1.6 1.6 3.2 0M49.6 24.8q1.6 1.6 3.2 0" />
    {#if outfit !== 'glasses'}<g transform="translate(-4 6)">{@render clothes()}</g>{/if}
    <path class="tail" d="M12 28c1 12 24 13 34 5.500-4-3-9-2.500-15-1.500-7 1.200-14 .5-19-4Z" />
    <path class="cream" d="M46 33.500c-3 2.200-7 3.600-11 4.200-.6-2 .4-4.600 2.200-6 3.200-.6 6.400-.3 8.800 1.800Z" />
    <g class="zzz"><text x="53" y="12">z</text><text x="58" y="7">z</text></g>
  {:else}
    <g class="whole">
      <path class="tail" d="M20 23C10 13 2 17 3 27c6 1.500 12 1 18 0Z" />
      <path class="cream" d="M3 27c-.4-3.600.4-6.700 2.700-8.200 1.700 2.600 2 6 1.200 9Z" />
      <g class="legs">
        <rect x="20" y="27" width="3.200" height="10" rx="1.600" />
        <rect x="25" y="27" width="3.200" height="10" rx="1.600" />
        <rect x="36" y="27" width="3.200" height="10" rx="1.600" />
        <rect x="41" y="27" width="3.200" height="10" rx="1.600" />
      </g>
      <ellipse class="fur" cx="32" cy="24" rx="14" ry="6.800" />
      <g class="head">
        <path class="fur" d="M41 21 42.500 8.500 47 13h5l4-5 .8 10L64 23l-11 5-10-2Z" />
        <path class="cream" d="M50 26.500 64 23l-9-3.200c-2.600 1.200-4.500 3.600-5 6.700Z" />
        {#if mood === 'happy'}
          <path class="line" d="M50.500 18.500q1.500-2 3 0" />
        {:else}
          <circle class="ink" cx="52" cy="18" r="1.300" />
        {/if}
        <circle class="ink" cx="63.500" cy="22.800" r="1.500" />
        {@render clothes()}
        {#if mood === 'sad'}<path class="tear" d="M51 21q-1.600 2.600 0 3.400 1.600-.8 0-3.400Z" />{/if}
      </g>
    </g>
  {/if}
</svg>

<style>
  .fox {
    flex-shrink: 0;
    width: 4.25rem;
    height: 2.75rem;
    overflow: visible;
  }

  .fur {
    fill: #cc7832;
  }

  .tail {
    fill: #b5662a;
  }

  .cream {
    fill: #f3e6d6;
  }

  .legs {
    fill: #5a3418;
  }

  .red {
    fill: #c0392f;
  }

  .dark {
    fill: #2b2d30;
    stroke: #9399b2;
    stroke-width: 0.5;
  }

  .gold {
    fill: #ffc66d;
    stroke: #a8762a;
    stroke-width: 0.6;
  }

  .frame {
    fill: rgb(255 255 255 / 25%);
    stroke: #2a1709;
    stroke-width: 0.9;
  }

  .ink {
    fill: #2a1709;
  }

  .tear {
    fill: var(--uw-info-solid);
  }

  .line {
    fill: none;
    stroke: #2a1709;
    stroke-width: 1.2;
    stroke-linecap: round;
  }

  .zzz {
    fill: var(--uw-fg-muted);
    font-size: 7px;
    font-weight: 700;
  }

  .legs rect {
    transform-box: fill-box;
    transform-origin: top;
  }

  .sad .head {
    transform: rotate(9deg);
    transform-origin: 44px 24px;
  }

  @media (prefers-reduced-motion: no-preference) {
    .run .legs rect {
      animation: step 0.36s ease-in-out infinite alternate;
    }

    .run .legs rect:nth-child(even) {
      animation-delay: -0.36s;
    }

    .run .whole {
      animation: bob 0.18s ease-in-out infinite alternate;
    }

    .happy .whole {
      animation: hop 0.4s ease-out 6 alternate;
    }

    .zzz text {
      animation: snore 2.8s ease-in-out infinite;
    }

    .zzz text:last-child {
      animation-delay: 0.7s;
    }
  }

  @keyframes step {
    from {
      transform: rotate(32deg);
    }
    to {
      transform: rotate(-32deg);
    }
  }

  @keyframes bob {
    to {
      transform: translateY(-1.5px);
    }
  }

  @keyframes hop {
    to {
      transform: translateY(-7px);
    }
  }

  @keyframes snore {
    0%,
    100% {
      opacity: 0;
    }
    50% {
      opacity: 1;
      transform: translateY(-2px);
    }
  }
</style>
