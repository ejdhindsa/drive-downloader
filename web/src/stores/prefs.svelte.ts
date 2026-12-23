const STORAGE_KEY = 'drive-downloader:prefs';

export type LogVoice = 'plain' | 'facility' | 'forge' | 'noir';

export type FoxOutfit = 'auto' | 'none' | 'scarf' | 'glasses' | 'hat' | 'crown' | 'santa';

interface Prefs {
  fox: boolean;
  outfit: FoxOutfit;
  logVoice: LogVoice;
  sounds: boolean;
  confetti: boolean;
}

const DEFAULTS: Prefs = {
  fox: true,
  outfit: 'auto',
  logVoice: 'plain',
  sounds: false,
  confetti: false,
};

function readPrefs(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Personal to this browser, unlike presets, which live on the server. */
export const prefs = $state<Prefs>(readPrefs());

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  prefs[key] = value;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Private browsing may block storage; the choice still lasts until the tab closes.
  }
}
