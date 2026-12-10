import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_THEME,
  THEMES,
  applyAppearance,
  normalizeAppearance,
  persistAppearance,
  readSavedAppearance,
} from '../src/data/appearance.js';

function makeRoot() {
  return { dataset: {} };
}

function makeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    values,
  };
}

test('all eight themes can be applied and persisted', () => {
  const root = makeRoot();
  const storage = makeStorage();

  assert.equal(THEMES.length, 8);
  assert.equal(new Set(THEMES.map(({ id }) => id)).size, 8);

  for (const { id } of THEMES) {
    assert.equal(applyAppearance(id, root), id);
    assert.equal(root.dataset.theme, id);
    assert.equal(persistAppearance(id, storage), true);
    assert.equal(readSavedAppearance(storage), id);
  }

  assert.equal(
    storage.values.get(APPEARANCE_STORAGE_KEY),
    THEMES[THEMES.length - 1].id
  );
});

test('every theme has its own centralized palette and background tokens', () => {
  const styles = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

  for (const { id } of THEMES) {
    const themeBlock = styles.match(
      new RegExp(`\\[data-theme="${id}"\\]\\s*\\{([^}]*)\\}`)
    );
    assert.ok(themeBlock, `missing CSS palette for ${id}`);
    for (const token of ['--background-art:', '--accent-color:', '--text-primary:']) {
      assert.ok(themeBlock[1].includes(token), `missing ${token} for ${id}`);
    }
  }
});

test('legacy dark and light preferences map to their closest named themes', () => {
  const storage = makeStorage({ [APPEARANCE_STORAGE_KEY]: 'dark' });

  assert.equal(normalizeAppearance('dark'), 'emerald-green');
  assert.equal(normalizeAppearance('light'), 'arctic-white');
  assert.equal(readSavedAppearance(storage), 'emerald-green');
  assert.equal(normalizeAppearance('unknown'), DEFAULT_THEME);
  assert.equal(normalizeAppearance(undefined), DEFAULT_THEME);
});

test('unavailable browser storage falls back without hiding unrelated errors', () => {
  const restrictedStorage = {
    getItem() {
      const error = new Error('storage is disabled');
      error.name = 'SecurityError';
      throw error;
    },
    setItem() {
      const error = new Error('storage is disabled');
      error.name = 'SecurityError';
      throw error;
    },
  };

  assert.equal(readSavedAppearance(restrictedStorage), null);
  assert.equal(persistAppearance('rose-gold', restrictedStorage), false);
  assert.throws(
    () => readSavedAppearance({ getItem() { throw new Error('unexpected'); } }),
    /unexpected/
  );
});
