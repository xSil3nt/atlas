import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_THEME_ID,
  THEME_FIELDS,
  THEME_PRESETS,
  contrastRatio,
  isHexColor,
  parseCustomPalette,
  resolveThemeVars,
  schemeForBg,
  serializeCustomPalette,
  validateThemePreference,
} from '../shared/themes.js';

test('all presets have unique ids, valid hex colors, and AA text contrast', () => {
  const ids = new Set();
  for (const preset of THEME_PRESETS) {
    assert.equal(ids.has(preset.id), false, `duplicate preset id: ${preset.id}`);
    ids.add(preset.id);
    assert.ok(preset.name.length > 0);
    for (const field of THEME_FIELDS) {
      assert.equal(isHexColor(preset.palette[field]), true, `${preset.id}.${field} invalid: ${preset.palette[field]}`);
    }
    const bgContrast = contrastRatio(preset.palette.text, preset.palette.bg);
    const surfaceContrast = contrastRatio(preset.palette.text, preset.palette.surface);
    assert.ok(bgContrast >= 4.5, `${preset.id} text/bg contrast ${bgContrast.toFixed(2)} < 4.5`);
    assert.ok(surfaceContrast >= 4.5, `${preset.id} text/surface contrast ${surfaceContrast.toFixed(2)} < 4.5`);
  }
  assert.ok(ids.has(DEFAULT_THEME_ID));
  assert.ok(THEME_PRESETS.some(p => schemeForBg(p.palette.bg) === 'light'));
  assert.ok(THEME_PRESETS.some(p => schemeForBg(p.palette.bg) === 'dark'));
});

test('validateThemePreference accepts presets, null, and valid custom palettes and rejects invalid input', () => {
  assert.deepEqual(validateThemePreference(null), { ok: true, value: null });
  assert.deepEqual(validateThemePreference({ preset: 'atlas' }), { ok: true, value: null });
  assert.deepEqual(validateThemePreference({ preset: 'dracula' }), { ok: true, value: { preset: 'dracula' } });

  const custom = {
    bg: '#101218',
    surface: '#181c26',
    accent: '#FFAA00',
    text: '#f5f6fa',
    muted: '#9aa0b4',
    danger: '#f87171',
  };
  assert.deepEqual(validateThemePreference({ preset: 'custom', custom }), {
    ok: true,
    value: {
      preset: 'custom',
      custom: { ...custom, accent: '#ffaa00' },
    },
  });

  assert.equal(validateThemePreference({ preset: 'nonexistent' }).ok, false);
  assert.equal(validateThemePreference({ preset: 'dracula', extra: 1 }).ok, false);
  assert.equal(validateThemePreference({ preset: 'custom', custom: { bg: '#101218' } }).ok, false);
  assert.equal(validateThemePreference({ preset: 'custom', custom: { ...custom, bg: 'red' } }).ok, false);
  assert.equal(validateThemePreference('dracula').ok, false);
});

test('resolveThemeVars selects readable on-accent ink and adapts overlays to scheme', () => {
  const atlas = resolveThemeVars({ preset: 'atlas' });
  assert.equal(atlas.scheme, 'dark');
  assert.equal(atlas.vars['--on-accent'], '#ffffff');

  const serika = resolveThemeVars({ preset: 'serika-dark' });
  assert.equal(serika.scheme, 'dark');
  assert.equal(serika.vars['--on-accent'], '#111318');

  const paper = resolveThemeVars({ preset: 'paper' });
  assert.equal(paper.scheme, 'light');
  assert.match(paper.vars['--inset-bg'], /^rgba\(0, 0, 0,/);
});

test('serializeCustomPalette and parseCustomPalette round-trip cleanly', () => {
  const palette = {
    bg: '#101218',
    surface: '#181c26',
    accent: '#ffaa00',
    text: '#f5f6fa',
    muted: '#9aa0b4',
    danger: '#f87171',
  };
  const encoded = serializeCustomPalette(palette);
  assert.deepEqual(parseCustomPalette(encoded), palette);
  assert.deepEqual(parseCustomPalette(JSON.stringify(palette)), palette);
  assert.equal(parseCustomPalette('not a palette'), null);
});
