import { DEFAULT_THEME_ID, normalizeThemePreference, resolveThemeVars } from './themes.js';

export const THEME_PREF_KEY = 'atlas.theme.v1';
export const THEME_VARS_KEY = 'atlas.theme.vars.v1';

let currentPreference = { preset: DEFAULT_THEME_ID };
let previewPreference = null;
let commitHandler = null;

function safeReadStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function updateMetaThemeColor(color) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && color) meta.setAttribute('content', color);
}

function applyResolved(resolved) {
  const root = document.documentElement;
  root.dataset.theme = resolved.id;
  root.dataset.themeScheme = resolved.scheme;
  for (const [name, value] of Object.entries(resolved.vars)) {
    root.style.setProperty(name, value);
  }
  updateMetaThemeColor(resolved.themeColor);
  document.dispatchEvent(new CustomEvent('atlas-theme-change', { detail: resolved }));
}

function persistTheme(preference, resolved) {
  if (preference.preset === DEFAULT_THEME_ID) {
    safeWriteStorage(THEME_PREF_KEY, null);
    safeWriteStorage(THEME_VARS_KEY, null);
    return;
  }
  safeWriteStorage(THEME_PREF_KEY, JSON.stringify(preference));
  safeWriteStorage(THEME_VARS_KEY, JSON.stringify({
    id: resolved.id,
    scheme: resolved.scheme,
    themeColor: resolved.themeColor,
    vars: resolved.vars,
  }));
}

export function initThemeEngine() {
  const raw = safeReadStorage(THEME_PREF_KEY);
  let stored = null;
  if (raw) {
    try {
      stored = normalizeThemePreference(JSON.parse(raw));
    } catch {
      stored = null;
    }
  }
  currentPreference = stored ?? { preset: DEFAULT_THEME_ID };
  previewPreference = null;
  const resolved = resolveThemeVars(currentPreference);
  applyResolved(resolved);
  if (stored) persistTheme(currentPreference, resolved);
  return resolved;
}

export function getThemePreference() {
  return currentPreference.preset === 'custom'
    ? { preset: 'custom', custom: { ...currentPreference.custom } }
    : { preset: currentPreference.preset };
}

export function getActiveTheme() {
  return resolveThemeVars(previewPreference ?? currentPreference);
}

export function setThemePreference(preference, { persist = true, notify = true } = {}) {
  const normalized = normalizeThemePreference(preference);
  if (!normalized) return null;
  currentPreference = normalized;
  previewPreference = null;
  const resolved = resolveThemeVars(currentPreference);
  applyResolved(resolved);
  if (persist) persistTheme(currentPreference, resolved);
  if (notify && commitHandler) {
    commitHandler(currentPreference.preset === DEFAULT_THEME_ID ? null : getThemePreference());
  }
  return resolved;
}

export function previewTheme(preference) {
  const normalized = normalizeThemePreference(preference);
  if (!normalized) return null;
  previewPreference = normalized;
  const resolved = resolveThemeVars(previewPreference);
  applyResolved(resolved);
  return resolved;
}

export function clearThemePreview() {
  if (!previewPreference) return getActiveTheme();
  previewPreference = null;
  const resolved = resolveThemeVars(currentPreference);
  applyResolved(resolved);
  return resolved;
}

export function onThemeCommit(handler) {
  commitHandler = typeof handler === 'function' ? handler : null;
}
