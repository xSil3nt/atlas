import './theme-picker.css';
import { copyText } from './dom.js';
import {
  DEFAULT_THEME_ID,
  THEME_FIELDS,
  THEME_PRESETS,
  getThemePreset,
  isHexColor,
  parseCustomPalette,
  schemeForBg,
  serializeCustomPalette,
} from './themes.js';
import {
  clearThemePreview,
  getActiveTheme,
  getThemePreference,
  previewTheme,
  setThemePreference,
} from './theme-engine.js';

const FIELD_LABELS = {
  bg: 'Background',
  surface: 'Surface',
  accent: 'Accent',
  text: 'Text',
  muted: 'Muted text',
  danger: 'Danger',
};

let mounted = false;
let dialogEl = null;

function createSwatches(colors) {
  const wrap = document.createElement('span');
  wrap.className = 'theme-swatches';
  wrap.setAttribute('aria-hidden', 'true');
  for (const color of colors) {
    const dot = document.createElement('span');
    dot.className = 'theme-swatch-dot';
    dot.style.background = color;
    wrap.append(dot);
  }
  return wrap;
}

function updateAccountSummary() {
  const active = getActiveTheme();
  const nameEl = document.getElementById('account-theme-name');
  const swatchEl = document.getElementById('account-theme-swatches');
  if (nameEl) nameEl.textContent = active.name;
  if (swatchEl) {
    swatchEl.replaceChildren(
      ...['bg', 'accent', 'text'].map(key => {
        const dot = document.createElement('span');
        dot.className = 'theme-swatch-dot';
        dot.style.background = active.palette[key];
        return dot;
      }),
    );
  }
}

export function openThemePicker() {
  if (!dialogEl) mountThemePicker();
  if (!dialogEl) return;
  if (!dialogEl.open) dialogEl.showModal();
}

export function mountThemePicker() {
  if (mounted) return;
  const dialog = document.getElementById('theme-dialog');
  if (!dialog) return;
  mounted = true;
  dialogEl = dialog;

  const accountOpenBtn = document.getElementById('account-theme-open');
  const accountToggleBtn = document.getElementById('account-toggle');

  dialog.innerHTML = `
    <header class="theme-dialog-head">
      <h2 id="theme-dialog-title">Theme</h2>
      <div class="theme-dialog-tabs" role="tablist" aria-label="Theme mode">
        <button type="button" class="theme-tab-btn" role="tab" data-tab="presets" aria-selected="true">Presets</button>
        <button type="button" class="theme-tab-btn" role="tab" data-tab="custom" aria-selected="false">Custom</button>
      </div>
      <form method="dialog"><button type="submit" class="atlas-modal-x" aria-label="Close">×</button></form>
    </header>
    <div class="theme-dialog-body">
      <section data-panel="presets">
        <div class="theme-toolbar">
          <input type="search" class="theme-search" placeholder="Search themes…" aria-label="Search themes">
          <div class="theme-filter-group" role="group" aria-label="Filter themes">
            <button type="button" class="theme-filter-btn" data-filter="all" aria-pressed="true">All</button>
            <button type="button" class="theme-filter-btn" data-filter="dark" aria-pressed="false">Dark</button>
            <button type="button" class="theme-filter-btn" data-filter="light" aria-pressed="false">Light</button>
          </div>
          <button type="button" class="theme-random-btn">Random</button>
        </div>
        <div class="theme-grid" role="list"></div>
        <p class="theme-empty" hidden>No matching themes.</p>
      </section>
      <section data-panel="custom" hidden>
        <div class="theme-custom-top">
          <label class="theme-base-label">
            Start from
            <select class="theme-base-select"></select>
          </label>
        </div>
        <div class="theme-color-grid"></div>
        <div class="theme-share-box">
          <div class="theme-share-row">
            <input type="text" class="theme-share-input" placeholder="Paste palette hex codes or JSON" aria-label="Palette string">
            <button type="button" class="theme-import-btn atlas-ghost">Import</button>
            <button type="button" class="theme-export-btn atlas-ghost">Copy palette</button>
          </div>
          <p class="theme-custom-status" role="status"></p>
        </div>
        <div class="theme-custom-actions">
          <button type="button" class="theme-reset-btn atlas-ghost">Reset to Atlas</button>
        </div>
      </section>
    </div>
  `;

  const tabBtns = [...dialog.querySelectorAll('.theme-tab-btn')];
  const presetsPanel = dialog.querySelector('[data-panel="presets"]');
  const customPanel = dialog.querySelector('[data-panel="custom"]');
  const searchInput = dialog.querySelector('.theme-search');
  const filterBtns = [...dialog.querySelectorAll('.theme-filter-btn')];
  const randomBtn = dialog.querySelector('.theme-random-btn');
  const grid = dialog.querySelector('.theme-grid');
  const emptyEl = dialog.querySelector('.theme-empty');
  const baseSelect = dialog.querySelector('.theme-base-select');
  const colorGrid = dialog.querySelector('.theme-color-grid');
  const shareInput = dialog.querySelector('.theme-share-input');
  const importBtn = dialog.querySelector('.theme-import-btn');
  const exportBtn = dialog.querySelector('.theme-export-btn');
  const resetBtn = dialog.querySelector('.theme-reset-btn');
  const statusEl = dialog.querySelector('.theme-custom-status');

  let activeTab = 'presets';
  let schemeFilter = 'all';
  let lastTrigger = accountToggleBtn;

  // Populate base preset selector
  const placeholderOpt = document.createElement('option');
  placeholderOpt.value = '';
  placeholderOpt.textContent = 'Choose preset…';
  baseSelect.append(placeholderOpt);
  for (const preset of THEME_PRESETS) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    baseSelect.append(opt);
  }

  // Build custom color fields
  const colorInputs = new Map();
  const hexInputs = new Map();
  for (const field of THEME_FIELDS) {
    const row = document.createElement('label');
    row.className = 'theme-color-field';

    const picker = document.createElement('input');
    picker.type = 'color';
    picker.className = 'theme-color-swatch';
    picker.setAttribute('aria-label', `${FIELD_LABELS[field]} color`);

    const meta = document.createElement('div');
    meta.className = 'theme-color-meta';
    const label = document.createElement('span');
    label.textContent = FIELD_LABELS[field];
    const hex = document.createElement('input');
    hex.type = 'text';
    hex.className = 'theme-color-hex';
    hex.maxLength = 7;
    hex.spellcheck = false;
    hex.setAttribute('aria-label', `${FIELD_LABELS[field]} hex`);

    meta.append(label, hex);
    row.append(picker, meta);
    colorGrid.append(row);
    colorInputs.set(field, picker);
    hexInputs.set(field, hex);
  }

  function setStatus(message = '', tone = '') {
    statusEl.textContent = message;
    if (tone) statusEl.dataset.tone = tone;
    else delete statusEl.dataset.tone;
  }

  function syncCustomFields(palette) {
    for (const field of THEME_FIELDS) {
      const value = palette[field];
      colorInputs.get(field).value = value;
      const hex = hexInputs.get(field);
      hex.value = value;
      hex.setAttribute('aria-invalid', 'false');
    }
  }

  function readCustomPaletteFromInputs() {
    const palette = {};
    for (const field of THEME_FIELDS) {
      const raw = colorInputs.get(field).value.toLowerCase();
      palette[field] = raw;
    }
    return palette;
  }

  function getFilteredPresets() {
    const query = searchInput.value.trim().toLowerCase();
    return THEME_PRESETS.filter(preset => {
      if (schemeFilter !== 'all' && schemeForBg(preset.palette.bg) !== schemeFilter) return false;
      if (query && !preset.name.toLowerCase().includes(query) && !preset.id.includes(query)) return false;
      return true;
    });
  }

  function renderPresetGrid() {
    const currentId = getThemePreference().preset;
    const items = getFilteredPresets();
    grid.replaceChildren();
    emptyEl.hidden = items.length > 0;

    for (const preset of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'theme-card';
      btn.dataset.preset = preset.id;
      btn.setAttribute('aria-pressed', currentId === preset.id ? 'true' : 'false');
      btn.style.setProperty('--card-bg', preset.palette.bg);
      btn.style.setProperty('--card-text', preset.palette.text);
      btn.style.setProperty('--card-accent', preset.palette.accent);
      const isLight = schemeForBg(preset.palette.bg) === 'light';
      btn.style.setProperty('--card-border', isLight ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.12)');

      const name = document.createElement('span');
      name.className = 'theme-card-name';
      name.textContent = preset.name;
      btn.append(name, createSwatches([preset.palette.accent, preset.palette.text, preset.palette.danger]));

      btn.addEventListener('mouseenter', () => previewTheme({ preset: preset.id }));
      btn.addEventListener('focus', () => previewTheme({ preset: preset.id }));
      btn.addEventListener('click', () => {
        setThemePreference({ preset: preset.id });
        syncPresetSelection();
        syncCustomFields(getActiveTheme().palette);
      });
      grid.append(btn);
    }
  }

  function syncPresetSelection() {
    const currentId = getThemePreference().preset;
    for (const btn of grid.querySelectorAll('.theme-card')) {
      btn.setAttribute('aria-pressed', btn.dataset.preset === currentId ? 'true' : 'false');
    }
  }

  function switchTab(tab) {
    activeTab = tab;
    clearThemePreview();
    for (const btn of tabBtns) {
      btn.setAttribute('aria-selected', btn.dataset.tab === tab ? 'true' : 'false');
    }
    presetsPanel.hidden = tab !== 'presets';
    customPanel.hidden = tab !== 'custom';
    if (tab === 'custom') {
      syncCustomFields(getActiveTheme().palette);
      setStatus();
    } else {
      renderPresetGrid();
    }
  }

  for (const btn of tabBtns) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }

  searchInput.addEventListener('input', renderPresetGrid);

  for (const btn of filterBtns) {
    btn.addEventListener('click', () => {
      schemeFilter = btn.dataset.filter;
      for (const b of filterBtns) b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      renderPresetGrid();
    });
  }

  grid.addEventListener('mouseleave', () => clearThemePreview());
  grid.addEventListener('focusout', event => {
    if (!grid.contains(event.relatedTarget)) clearThemePreview();
  });

  randomBtn.addEventListener('click', () => {
    const pool = getFilteredPresets();
    if (!pool.length) return;
    const currentId = getThemePreference().preset;
    const candidates = pool.length > 1 ? pool.filter(p => p.id !== currentId) : pool;
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    setThemePreference({ preset: pick.id });
    syncPresetSelection();
    syncCustomFields(getActiveTheme().palette);
  });

  baseSelect.addEventListener('change', () => {
    const preset = getThemePreset(baseSelect.value);
    if (!preset) return;
    syncCustomFields(preset.palette);
    setThemePreference({ preset: 'custom', custom: { ...preset.palette } });
    setStatus(`Loaded ${preset.name}.`);
    baseSelect.value = '';
  });

  for (const field of THEME_FIELDS) {
    colorInputs.get(field).addEventListener('input', event => {
      const value = event.target.value.toLowerCase();
      const hex = hexInputs.get(field);
      hex.value = value;
      hex.setAttribute('aria-invalid', 'false');
      const palette = readCustomPaletteFromInputs();
      setThemePreference({ preset: 'custom', custom: palette });
      syncPresetSelection();
    });

    hexInputs.get(field).addEventListener('input', event => {
      let value = event.target.value.trim();
      if (value && !value.startsWith('#')) value = '#' + value;
      if (isHexColor(value)) {
        const lower = value.toLowerCase();
        event.target.setAttribute('aria-invalid', 'false');
        colorInputs.get(field).value = lower;
        const palette = readCustomPaletteFromInputs();
        setThemePreference({ preset: 'custom', custom: palette });
        syncPresetSelection();
      } else {
        event.target.setAttribute('aria-invalid', 'true');
      }
    });
  }

  exportBtn.addEventListener('click', async () => {
    const encoded = serializeCustomPalette(readCustomPaletteFromInputs());
    shareInput.value = encoded;
    try {
      await copyText(encoded);
      setStatus('Palette copied to clipboard.', 'success');
    } catch {
      shareInput.select();
      setStatus('Palette ready to copy.');
    }
  });

  importBtn.addEventListener('click', () => {
    const parsed = parseCustomPalette(shareInput.value);
    if (!parsed) {
      setStatus('Enter 6 #rrggbb hex codes (comma-separated) or valid theme JSON.', 'error');
      return;
    }
    syncCustomFields(parsed);
    setThemePreference({ preset: 'custom', custom: parsed });
    syncPresetSelection();
    setStatus('Custom palette applied.', 'success');
  });

  resetBtn.addEventListener('click', () => {
    const resolved = setThemePreference({ preset: DEFAULT_THEME_ID });
    syncPresetSelection();
    syncCustomFields(resolved.palette);
    setStatus('Reset to Atlas.');
  });

  function show(trigger) {
    lastTrigger = trigger || accountToggleBtn;
    renderPresetGrid();
    syncCustomFields(getActiveTheme().palette);
    if (!dialog.open) dialog.showModal();
  }

  accountOpenBtn?.addEventListener('click', () => {
    const accountDialog = document.getElementById('account-dialog');
    if (accountDialog?.open) accountDialog.close();
    show(accountToggleBtn || accountOpenBtn);
  });

  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });

  dialog.addEventListener('close', () => {
    clearThemePreview();
    if (activeTab === 'presets') syncPresetSelection();
    lastTrigger?.focus?.();
  });

  document.addEventListener('atlas-theme-change', () => {
    updateAccountSummary();
    if (dialog.open && activeTab === 'presets') syncPresetSelection();
  });

  updateAccountSummary();
  renderPresetGrid();
}
