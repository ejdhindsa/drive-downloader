import type { LifetimeStats } from '../api/types';
import type { FoxOutfit } from '../stores/prefs.svelte';

const TB = 1024 ** 4;

type Wearable = Exclude<FoxOutfit, 'auto' | 'none'>;

interface Outfit {
  id: Wearable;
  label: string;
  goal: string;
  isEarned: (stats: LifetimeStats, today: Date) => boolean;
}

/** From the easiest to the hardest, so the last one earned is the best. */
export const OUTFITS: Outfit[] = [
  { id: 'scarf', label: 'Scarf', goal: '10 transfers', isEarned: (s) => s.transfers >= 10 },
  { id: 'glasses', label: 'Glasses', goal: '100 transfers', isEarned: (s) => s.transfers >= 100 },
  { id: 'hat', label: 'Top hat', goal: '500 transfers', isEarned: (s) => s.transfers >= 500 },
  { id: 'crown', label: 'Crown', goal: '1 TB moved', isEarned: (s) => s.bytes >= TB },
  {
    id: 'santa',
    label: 'Santa hat',
    goal: 'December',
    isEarned: (_stats, today) => today.getMonth() === 11,
  },
];

export function pickOutfit(
  choice: FoxOutfit,
  stats: LifetimeStats | null,
  today = new Date(),
): Wearable | null {
  if (choice === 'none' || !stats) return null;
  const earned = OUTFITS.filter((outfit) => outfit.isEarned(stats, today));
  const chosen =
    choice === 'auto' ? earned.at(-1) : earned.find((outfit) => outfit.id === choice);
  return chosen?.id ?? null;
}
