<script lang="ts">
  import { fetchYearReview } from '../api/client';
  import type { YearReview } from '../api/types';
  import { formatBytes, formatSpeed } from '../utils/format';

  let year = $state(new Date().getFullYear());
  let review = $state<YearReview | null>(null);
  let failed = $state(false);

  $effect(() => {
    failed = false;
    fetchYearReview(year).then(
      (result) => (review = result),
      () => (failed = true),
    );
  });

  const monthName = (month: number, style: 'long' | 'narrow') =>
    new Date(2024, month - 1, 15).toLocaleDateString([], { month: style });
  // 7 January 2024 was a Sunday, which is day 0 for the server.
  const weekdayName = (weekday: number) =>
    new Date(2024, 0, 7 + weekday).toLocaleDateString([], { weekday: 'long' });
  const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

  function tellStory(r: YearReview): string[] {
    const lines = [
      `I carried ${count(r.transfers, 'file')} to Drive for you, ${formatBytes(r.bytes)} in all. My legs are fine, thank you.`,
    ];
    if (r.busiestMonth && r.transfers > 3) {
      lines.push(
        `${monthName(r.busiestMonth.month, 'long')} was the busy one: ${count(r.busiestMonth.transfers, 'trip')}, ${formatBytes(r.busiestMonth.bytes)}.`,
      );
    }
    if (r.favouriteWeekday && r.transfers > 6) {
      lines.push(`You like ${weekdayName(r.favouriteWeekday.weekday)}s. I nap on the others.`);
    }
    if (r.longestStreakDays > 1) {
      lines.push(`We once ran ${r.longestStreakDays} days in a row.`);
    }
    if (r.nightTransfers > 0) {
      lines.push(
        `${count(r.nightTransfers, 'trip')} ended between midnight and 5 AM. Foxes are nocturnal. What is your excuse?`,
      );
    }
    if (r.largest) {
      lines.push(`The heaviest was ${r.largest.filename}, ${formatBytes(r.largest.bytes)}.`);
    }
    if (r.fastest) {
      lines.push(`My best sprint: ${formatSpeed(r.fastest.bytesPerSec)}, with ${r.fastest.filename}.`);
    }
    if (r.topHoster && r.topFolder) {
      lines.push(`Most came from ${r.topHoster.name}, and most went to ${r.topFolder.path}.`);
    }
    return lines;
  }

  let topMonth = $derived(Math.max(1, ...(review?.months ?? [])));
</script>

<section>
  <div class="head">
    <h3>Your {year} with the fox</h3>
    {#if review && review.years.length > 1}
      <select aria-label="Year" bind:value={year}>
        {#each review.years as option (option)}<option value={option}>{option}</option>{/each}
      </select>
    {/if}
  </div>
  {#if failed}
    <p>Could not load the year. Try again in a moment.</p>
  {:else if review && review.transfers === 0}
    <p>No finished transfers in {year}.</p>
  {:else if review}
    <ol aria-label="Transfers per month">
      {#each review.months as transfers, index (index)}
        <li title={`${monthName(index + 1, 'long')}: ${transfers}`}>
          <span class="bar" style:height={`${(transfers / topMonth) * 100}%`}></span>
          <span class="month" aria-label={`${monthName(index + 1, 'long')}: ${transfers}`}>
            {monthName(index + 1, 'narrow')}
          </span>
        </li>
      {/each}
    </ol>
    {#each tellStory(review) as line (line)}<p class="line">{line}</p>{/each}
  {/if}
</section>

<style>
  section {
    display: grid;
    gap: var(--uw-space-2);
    padding-top: var(--uw-space-3);
    border-top: 1px solid var(--uw-border-subtle);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  h3 {
    font-size: var(--uw-font-size-sm);
  }

  p {
    color: var(--uw-fg-muted);
    font-size: var(--uw-font-size-xs);
  }

  .line {
    color: var(--uw-fg-default);
    font-size: var(--uw-font-size-sm);
    overflow-wrap: anywhere;
  }

  select {
    padding: var(--uw-space-1) var(--uw-space-2);
    background: var(--uw-bg-subtle);
    color: var(--uw-fg-default);
    border: 1px solid var(--uw-border-default);
    border-radius: var(--uw-radius-md);
  }

  ol {
    display: grid;
    grid-template-columns: repeat(12, 1fr);
    gap: var(--uw-space-1);
    height: 5.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    align-items: end;
    justify-items: center;
  }

  .bar {
    width: 100%;
    max-width: 1.5rem;
    min-height: 2px;
    background: #cc7832;
    border-radius: var(--uw-radius-sm) var(--uw-radius-sm) 0 0;
  }

  .month {
    color: var(--uw-fg-muted);
    font-size: var(--uw-font-size-xs);
  }
</style>
