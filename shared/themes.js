export const DEFAULT_THEME_ID = 'atlas';
export const THEME_FIELDS = ['bg', 'surface', 'accent', 'text', 'muted', 'danger'];

export const THEME_PRESETS = [
  {
    id: 'atlas',
    name: 'Atlas',
    palette: { bg: '#0a0c12', surface: '#121622', accent: '#6366f1', text: '#eef0f6', muted: '#8b93a8', danger: '#f87171' },
  },
  // Dark themes
  {
    id: 'serika-dark',
    name: 'Serika Dark',
    palette: { bg: '#323437', surface: '#2c2e31', accent: '#e2b714', text: '#d1d0c5', muted: '#8a8c8f', danger: '#ca4754' },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    palette: { bg: '#282a36', surface: '#21222c', accent: '#bd93f9', text: '#f8f8f2', muted: '#95a1c4', danger: '#ff5555' },
  },
  {
    id: 'nord',
    name: 'Nord',
    palette: { bg: '#2e3440', surface: '#3b4252', accent: '#88c0d0', text: '#eceff4', muted: '#9aa5ba', danger: '#bf616a' },
  },
  {
    id: 'catppuccin',
    name: 'Catppuccin',
    palette: { bg: '#1e1e2e', surface: '#181825', accent: '#cba6f7', text: '#cdd6f4', muted: '#9399b2', danger: '#f38ba8' },
  },
  {
    id: 'gruvbox-dark',
    name: 'Gruvbox Dark',
    palette: { bg: '#282828', surface: '#32302f', accent: '#d79921', text: '#ebdbb2', muted: '#a89984', danger: '#fb4934' },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    palette: { bg: '#1a1b26', surface: '#24283b', accent: '#7aa2f7', text: '#c0caf5', muted: '#8590b8', danger: '#f7768e' },
  },
  {
    id: 'rose-pine',
    name: 'Rosé Pine',
    palette: { bg: '#191724', surface: '#1f1d2e', accent: '#c4a7e7', text: '#e0def4', muted: '#908caa', danger: '#eb6f92' },
  },
  {
    id: 'carbon',
    name: 'Carbon',
    palette: { bg: '#313131', surface: '#262626', accent: '#f66e0d', text: '#f5e6c8', muted: '#9e9e9e', danger: '#e72d2d' },
  },
  {
    id: 'olivia',
    name: 'Olivia',
    palette: { bg: '#1c1b1d', surface: '#262223', accent: '#deaf9d', text: '#f2efed', muted: '#9e8f8c', danger: '#cf6679' },
  },
  {
    id: 'laser',
    name: 'Laser',
    palette: { bg: '#221b44', surface: '#181233', accent: '#009eaf', text: '#dbe7e8', muted: '#a18dc2', danger: '#ff4d94' },
  },
  {
    id: 'monokai',
    name: 'Monokai',
    palette: { bg: '#272822', surface: '#1e1f1c', accent: '#a6e22e', text: '#f8f8f2', muted: '#9c9a8b', danger: '#f92672' },
  },
  {
    id: 'midnight',
    name: 'Midnight',
    palette: { bg: '#0b0e13', surface: '#141923', accent: '#60759f', text: '#c2cddb', muted: '#7a8ba6', danger: '#c27070' },
  },
  {
    id: 'terra',
    name: 'Terra',
    palette: { bg: '#0c100e', surface: '#151c18', accent: '#89c559', text: '#e0eed4', muted: '#809b88', danger: '#d35f5f' },
  },
  {
    id: 'blueberry-dark',
    name: 'Blueberry Dark',
    palette: { bg: '#212b42', surface: '#1b2336', accent: '#add7ff', text: '#e4eeff', muted: '#8fa4c8', danger: '#df4576' },
  },
  {
    id: 'vampire',
    name: 'Vampire',
    palette: { bg: '#161116', surface: '#211921', accent: '#d94862', text: '#f0e4e8', muted: '#9f8690', danger: '#ff4f6d' },
  },
  {
    id: 'solarized-dark',
    name: 'Solarized Dark',
    palette: { bg: '#002b36', surface: '#073642', accent: '#2aa198', text: '#eee8d5', muted: '#839496', danger: '#dc322f' },
  },
  {
    id: 'stealth',
    name: 'Stealth',
    palette: { bg: '#010203', surface: '#0c0f14', accent: '#6f7b8c', text: '#d8dee9', muted: '#6b7280', danger: '#e06c75' },
  },
  {
    id: 'botanical-dark',
    name: 'Botanical',
    palette: { bg: '#1f2b26', surface: '#27352f', accent: '#9cc5a1', text: '#e7efe9', muted: '#8ea396', danger: '#d97272' },
  },
  // Light themes
  {
    id: 'serika-light',
    name: 'Serika Light',
    palette: { bg: '#e1e1e3', surface: '#ececef', accent: '#d4a600', text: '#2c2e31', muted: '#686b70', danger: '#c23a47' },
  },
  {
    id: 'catppuccin-latte',
    name: 'Catppuccin Latte',
    palette: { bg: '#eff1f5', surface: '#e6e9ef', accent: '#8839ef', text: '#4c4f69', muted: '#6c6f85', danger: '#d20f39' },
  },
  {
    id: 'nord-light',
    name: 'Nord Light',
    palette: { bg: '#eceff4', surface: '#e5e9f0', accent: '#5e81ac', text: '#2e3440', muted: '#5c6678', danger: '#bf616a' },
  },
  {
    id: 'paper',
    name: 'Paper',
    palette: { bg: '#eeeeee', surface: '#f7f7f7', accent: '#444444', text: '#222222', muted: '#666666', danger: '#c62828' },
  },
  {
    id: 'gruvbox-light',
    name: 'Gruvbox Light',
    palette: { bg: '#fbf1c7', surface: '#f2e5bc', accent: '#b57614', text: '#3c3836', muted: '#665c54', danger: '#9d0006' },
  },
  {
    id: 'rose-pine-dawn',
    name: 'Rosé Pine Dawn',
    palette: { bg: '#faf4ed', surface: '#fffaf3', accent: '#907aa9', text: '#575279', muted: '#797593', danger: '#b4637a' },
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    palette: { bg: '#fdf6e3', surface: '#eee8d5', accent: '#268bd2', text: '#435256', muted: '#657b83', danger: '#dc322f' },
  },
  {
    id: '9009',
    name: '9009',
    palette: { bg: '#eeebe2', surface: '#e4dfd2', accent: '#7c9a6e', text: '#2b2a27', muted: '#6e6a61', danger: '#c45b52' },
  },
  {
    id: 'matcha-milk',
    name: 'Matcha Milk',
    palette: { bg: '#f1f4ed', surface: '#e6ece0', accent: '#5b7f4f', text: '#273125', muted: '#5d6b59', danger: '#b84a4a' },
  },
];

const PRESET_MAP = new Map(THEME_PRESETS.map(preset => [preset.id, preset]));

export function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function normalizeHex(value) {
  return isHexColor(value) ? value.toLowerCase() : null;
}

export function hexToRgb(hex) {
  const clean = normalizeHex(hex) || '#000000';
  return [
    parseInt(clean.slice(1, 3), 16),
    parseInt(clean.slice(3, 5), 16),
    parseInt(clean.slice(5, 7), 16),
  ];
}

export function rgbToHex(r, g, b) {
  const clamp = v => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + [r, g, b].map(v => clamp(v).toString(16).padStart(2, '0')).join('');
}

export function mixHex(hexA, hexB, weight = 0.5) {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, weight));
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

export function rgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

export function relativeLuminance(hex) {
  const linear = hexToRgb(hex).map(channel => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const light = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (light + 0.05) / (dark + 0.05);
}

export function schemeForBg(bg) {
  return relativeLuminance(bg) > 0.42 ? 'light' : 'dark';
}

export function getThemePreset(id) {
  return PRESET_MAP.get(id) ?? null;
}

function normalizeCustomPalette(custom) {
  if (!custom || typeof custom !== 'object' || Array.isArray(custom)) return null;
  const keys = Object.keys(custom);
  if (keys.length !== THEME_FIELDS.length) return null;
  const palette = {};
  for (const field of THEME_FIELDS) {
    const hex = normalizeHex(custom[field]);
    if (!hex) return null;
    palette[field] = hex;
  }
  return palette;
}

export function normalizeThemePreference(input) {
  if (input === null || input === undefined) return { preset: DEFAULT_THEME_ID };
  if (typeof input === 'string') {
    const preset = getThemePreset(input);
    return preset ? { preset: preset.id } : null;
  }
  if (typeof input !== 'object' || Array.isArray(input)) return null;
  if (input.preset === 'custom') {
    const custom = normalizeCustomPalette(input.custom);
    return custom ? { preset: 'custom', custom } : null;
  }
  if (typeof input.preset === 'string') {
    const preset = getThemePreset(input.preset);
    return preset ? { preset: preset.id } : null;
  }
  return null;
}

export function validateThemePreference(input) {
  if (input === null || input === undefined) {
    return { ok: true, value: null };
  }
  if (typeof input === 'object' && !Array.isArray(input)) {
    const serialized = JSON.stringify(input);
    if (serialized.length > 512) {
      return { ok: false, error: 'Theme data is too large.' };
    }
    const keys = Object.keys(input);
    if (input.preset === 'custom') {
      if (keys.some(key => key !== 'preset' && key !== 'custom')) {
        return { ok: false, error: 'Unexpected theme fields.' };
      }
      const custom = normalizeCustomPalette(input.custom);
      if (!custom) {
        return { ok: false, error: 'Custom theme must include 6 valid #rrggbb colors.' };
      }
      return { ok: true, value: { preset: 'custom', custom } };
    }
    if (keys.length !== 1 || typeof input.preset !== 'string') {
      return { ok: false, error: 'Choose a valid theme preset.' };
    }
    const preset = getThemePreset(input.preset);
    if (!preset) {
      return { ok: false, error: 'Unknown theme preset.' };
    }
    return { ok: true, value: preset.id === DEFAULT_THEME_ID ? null : { preset: preset.id } };
  }
  return { ok: false, error: 'Invalid theme preference.' };
}

export function serializeCustomPalette(palette) {
  const clean = normalizeCustomPalette(palette);
  if (!clean) return '';
  return THEME_FIELDS.map(field => clean[field]).join(',');
}

export function parseCustomPalette(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed?.preset === 'custom' && parsed.custom) return normalizeCustomPalette(parsed.custom);
      return normalizeCustomPalette(parsed);
    } catch {
      return null;
    }
  }
  const tokens = trimmed.split(/[\s,]+/).filter(Boolean);
  if (tokens.length !== THEME_FIELDS.length) return null;
  const palette = {};
  for (let i = 0; i < THEME_FIELDS.length; i++) {
    const raw = tokens[i].startsWith('#') ? tokens[i] : '#' + tokens[i];
    const hex = normalizeHex(raw);
    if (!hex) return null;
    palette[THEME_FIELDS[i]] = hex;
  }
  return palette;
}

export function resolveThemePalette(preference) {
  const norm = normalizeThemePreference(preference) ?? { preset: DEFAULT_THEME_ID };
  if (norm.preset === 'custom') {
    return {
      id: 'custom',
      name: 'Custom',
      scheme: schemeForBg(norm.custom.bg),
      palette: { ...norm.custom },
    };
  }
  const preset = getThemePreset(norm.preset) ?? getThemePreset(DEFAULT_THEME_ID);
  return {
    id: preset.id,
    name: preset.name,
    scheme: schemeForBg(preset.palette.bg),
    palette: { ...preset.palette },
  };
}

export function resolveThemeVars(preference) {
  const resolved = resolveThemePalette(preference);
  const { id, scheme, palette } = resolved;
  const { bg, surface, accent, text, muted, danger } = palette;
  const isLight = scheme === 'light';

  if (id === DEFAULT_THEME_ID) {
    return {
      id,
      name: resolved.name,
      scheme: 'dark',
      themeColor: bg,
      palette,
      vars: {
        '--bg': '#0a0c12',
        '--bg-gradient': 'radial-gradient(ellipse 100% 70% at 50% -15%, rgba(99, 102, 241, 0.06), transparent 65%)',
        '--surface': 'rgba(18, 22, 34, 0.85)',
        '--surface2': 'rgba(24, 30, 48, 0.9)',
        '--surface-solid': '#121622',
        '--border': 'rgba(255, 255, 255, 0.08)',
        '--border-subtle': 'rgba(255, 255, 255, 0.04)',
        '--border-strong': 'rgba(255, 255, 255, 0.14)',
        '--accent': '#6366f1',
        '--accent-hover': '#818cf8',
        '--accent-dim': 'rgba(99, 102, 241, 0.18)',
        '--accent-soft': 'rgba(99, 102, 241, 0.1)',
        '--accent-border': 'rgba(129, 140, 248, 0.42)',
        '--accent-glow': 'rgba(99, 102, 241, 0.35)',
        '--on-accent': '#ffffff',
        '--danger': '#f87171',
        '--warning': '#fbbf24',
        '--success': '#34d399',
        '--text': '#eef0f6',
        '--muted': '#8b93a8',
        '--muted2': '#5c6478',
        '--inset-bg': 'rgba(0, 0, 0, 0.3)',
        '--inset-bg-subtle': 'rgba(0, 0, 0, 0.18)',
        '--hover-bg': 'rgba(255, 255, 255, 0.04)',
        '--hover-bg-strong': 'rgba(255, 255, 255, 0.08)',
        '--overlay-bg': 'rgba(10, 12, 18, 0.88)',
        '--backdrop-bg': 'rgba(0, 0, 0, 0.65)',
        '--shadow-card': '0 8px 32px rgba(0, 0, 0, 0.45)',
      },
    };
  }

  const surface2 = isLight ? mixHex(surface, '#000000', 0.045) : mixHex(surface, '#ffffff', 0.06);
  const accentHover = isLight ? mixHex(accent, '#000000', 0.14) : mixHex(accent, '#ffffff', 0.2);
  const onAccent = contrastRatio(accent, '#ffffff') >= contrastRatio(accent, '#111318') ? '#ffffff' : '#111318';
  const muted2 = mixHex(muted, bg, 0.4);
  const warning = isLight ? '#b45309' : '#fbbf24';
  const success = isLight ? '#15803d' : '#34d399';

  return {
    id,
    name: resolved.name,
    scheme,
    themeColor: bg,
    palette,
    vars: {
      '--bg': bg,
      '--bg-gradient': `radial-gradient(ellipse 100% 70% at 50% -15%, ${rgba(accent, isLight ? 0.08 : 0.07)}, transparent 65%)`,
      '--surface': rgba(surface, isLight ? 0.88 : 0.86),
      '--surface2': rgba(surface2, 0.92),
      '--surface-solid': surface,
      '--border': isLight ? 'rgba(0, 0, 0, 0.11)' : 'rgba(255, 255, 255, 0.09)',
      '--border-subtle': isLight ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.045)',
      '--border-strong': isLight ? 'rgba(0, 0, 0, 0.19)' : 'rgba(255, 255, 255, 0.16)',
      '--accent': accent,
      '--accent-hover': accentHover,
      '--accent-dim': rgba(accent, isLight ? 0.15 : 0.18),
      '--accent-soft': rgba(accent, isLight ? 0.08 : 0.1),
      '--accent-border': rgba(accent, 0.45),
      '--accent-glow': rgba(accent, isLight ? 0.24 : 0.35),
      '--on-accent': onAccent,
      '--danger': danger,
      '--warning': warning,
      '--success': success,
      '--text': text,
      '--muted': muted,
      '--muted2': muted2,
      '--inset-bg': isLight ? 'rgba(0, 0, 0, 0.06)' : 'rgba(0, 0, 0, 0.3)',
      '--inset-bg-subtle': isLight ? 'rgba(0, 0, 0, 0.035)' : 'rgba(0, 0, 0, 0.18)',
      '--hover-bg': isLight ? 'rgba(0, 0, 0, 0.045)' : 'rgba(255, 255, 255, 0.045)',
      '--hover-bg-strong': isLight ? 'rgba(0, 0, 0, 0.085)' : 'rgba(255, 255, 255, 0.09)',
      '--overlay-bg': rgba(bg, isLight ? 0.94 : 0.9),
      '--backdrop-bg': isLight ? 'rgba(15, 23, 42, 0.45)' : 'rgba(0, 0, 0, 0.65)',
      '--shadow-card': isLight ? '0 8px 28px rgba(0, 0, 0, 0.12)' : '0 8px 32px rgba(0, 0, 0, 0.45)',
    },
  };
}
