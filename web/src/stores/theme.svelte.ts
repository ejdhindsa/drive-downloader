import {
  type PaletteName,
  type ThemePreference,
  getPalette,
  getPreference,
  setPalette,
  setTheme,
  subscribe,
} from '@unwreck/core/theme';

export const MODES: Array<{ id: ThemePreference; label: string }> = [
  { id: 'system', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

class ThemeStore {
  mode = $state<ThemePreference>(getPreference());
  palette = $state<PaletteName>(getPalette());

  constructor() {
    subscribe(() => {
      this.mode = getPreference();
      this.palette = getPalette();
    });
  }

  selectMode(mode: ThemePreference) {
    setTheme(mode);
  }

  selectPalette(palette: PaletteName) {
    setPalette(palette);
  }
}

export const theme = new ThemeStore();
