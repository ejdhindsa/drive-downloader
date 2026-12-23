import { type ThemePreference, getPreference, setTheme, subscribe } from '@unwreck/core/theme';

export type ThemeId = ThemePreference | 'blackfox';

// index.html reads this key too, before first paint.
const PALETTE_KEY = 'drive-downloader:palette';

export const THEMES: Array<{ id: ThemeId; label: string; swatches: [string, string, string] }> = [
  { id: 'system', label: 'Auto', swatches: ['#ffffff', '#439124', '#101a12'] },
  { id: 'light', label: 'Light', swatches: ['#ffffff', '#439124', '#dfe8dc'] },
  { id: 'dark', label: 'Dark', swatches: ['#101a12', '#439124', '#26352a'] },
  { id: 'blackfox', label: 'BlackFox', swatches: ['#1e1f22', '#a5d0f8', '#cc7832'] },
];

function readTheme(): ThemeId {
  return document.documentElement.dataset.palette === 'blackfox' ? 'blackfox' : getPreference();
}

class ThemeStore {
  current = $state<ThemeId>(readTheme());

  constructor() {
    subscribe(() => (this.current = readTheme()));
    window.addEventListener('storage', (event) => {
      if (event.key !== PALETTE_KEY) return;
      this.applyPalette(event.newValue === 'blackfox');
      this.current = readTheme();
    });
  }

  select(id: ThemeId) {
    const isBlackfox = id === 'blackfox';
    this.applyPalette(isBlackfox);
    if (isBlackfox) localStorage.setItem(PALETTE_KEY, id);
    else localStorage.removeItem(PALETTE_KEY);
    setTheme(isBlackfox ? 'dark' : id);
    this.current = id;
  }

  private applyPalette(isBlackfox: boolean) {
    if (isBlackfox) document.documentElement.dataset.palette = 'blackfox';
    else delete document.documentElement.dataset.palette;
  }
}

export const theme = new ThemeStore();
