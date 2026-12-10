export const APPEARANCE_STORAGE_KEY = 'paychase-theme';
export const DEFAULT_THEME = 'emerald-green';

export const THEMES = Object.freeze([
  {
    id: 'emerald-green',
    name: 'Emerald Green',
    mode: 'dark',
    description: 'Deep forest surfaces with PayChase emerald highlights.',
  },
  {
    id: 'deep-sea-blue',
    name: 'Deep Sea Blue',
    mode: 'dark',
    description: 'Oceanic navy surfaces with clear blue accents.',
  },
  {
    id: 'aurora-purple',
    name: 'Aurora Purple',
    mode: 'dark',
    description: 'A subtle night-sky palette with aurora violet details.',
  },
  {
    id: 'midnight-black',
    name: 'Midnight Black',
    mode: 'dark',
    description: 'Quiet charcoal surfaces with cool silver-green accents.',
  },
  {
    id: 'arctic-white',
    name: 'Arctic White',
    mode: 'light',
    description: 'Bright, calm surfaces with crisp glacier-blue accents.',
  },
  {
    id: 'sunset-amber',
    name: 'Sunset Amber',
    mode: 'dark',
    description: 'Warm, low-glare charcoal with refined amber highlights.',
  },
  {
    id: 'slate-grey',
    name: 'Slate Grey',
    mode: 'dark',
    description: 'Balanced graphite surfaces with tailored steel-blue accents.',
  },
  {
    id: 'rose-gold',
    name: 'Rose Gold',
    mode: 'light',
    description: 'Soft blush surfaces with deep rose and champagne details.',
  },
]);

const THEME_IDS = new Set(THEMES.map(({ id }) => id));
const LEGACY_THEMES = Object.freeze({
  dark: 'emerald-green',
  light: 'arctic-white',
});

export function normalizeAppearance(theme) {
  if (THEME_IDS.has(theme)) return theme;
  return LEGACY_THEMES[theme] || DEFAULT_THEME;
}

export function getTheme(theme) {
  const resolved = normalizeAppearance(theme);
  return THEMES.find(({ id }) => id === resolved);
}

export function applyAppearance(theme, root) {
  const resolved = normalizeAppearance(theme);
  root.dataset.theme = resolved;
  return resolved;
}

export function readSavedAppearance(storage) {
  try {
    const saved = (storage || globalThis.localStorage).getItem(APPEARANCE_STORAGE_KEY);
    if (saved == null) return null;
    return normalizeAppearance(saved);
  } catch (error) {
    if (error?.name === 'SecurityError') return null;
    throw error;
  }
}

export function persistAppearance(theme, storage) {
  try {
    (storage || globalThis.localStorage).setItem(
      APPEARANCE_STORAGE_KEY,
      normalizeAppearance(theme)
    );
    return true;
  } catch (error) {
    if (error?.name === 'SecurityError') return false;
    throw error;
  }
}
