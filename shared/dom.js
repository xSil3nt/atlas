import { modeLabel } from './modes.js';

export { modeLabel };

const BOOLEAN_PROPS = new Set(['disabled', 'hidden', 'checked', 'selected', 'readOnly', 'readonly', 'multiple']);
const copyTimers = new WeakMap();

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'text') node.textContent = value ?? '';
    else if (key === 'className') node.className = value ?? '';
    else if (key === 'dataset' && value && typeof value === 'object') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (BOOLEAN_PROPS.has(key)) {
      const prop = key === 'readonly' ? 'readOnly' : key;
      node[prop] = value === '' ? true : Boolean(value);
    } else if (value !== undefined && value !== null && value !== false) {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children) {
    if (child !== undefined && child !== null && child !== false) node.append(child);
  }
  return node;
}

export function pill(text, tone = 'muted') {
  return el('span', { className: 'atlas-pill', text, dataset: { tone } });
}

export function isAdminUser(user) {
  return String(user?.role || '').toLowerCase() === 'admin';
}

export function tokenIcon(resource, className = 'rtoken') {
  return el('img', {
    className,
    src: `/tokens/${resource.toLowerCase()}.png`,
    alt: resource,
    title: resource,
  });
}

export function renderTextWithTokens(target, text) {
  const value = String(text ?? '');
  const pattern = /<(blood|heart|brain|soul|eye)>/g;
  let previous = 0;
  target.replaceChildren();
  for (const match of value.matchAll(pattern)) {
    target.append(document.createTextNode(value.slice(previous, match.index)));
    target.append(tokenIcon(match[1][0].toUpperCase() + match[1].slice(1)));
    previous = match.index + match[0].length;
  }
  target.append(document.createTextNode(value.slice(previous)));
}

export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const textarea = Object.assign(document.createElement('textarea'), {
    value: text,
    style: 'position:fixed;opacity:0',
  });
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    return document.execCommand('copy');
  } finally {
    textarea.remove();
  }
}

export function flashCopied(button, defaultLabel = 'Copy', { label = 'Copied', duration = 1800 } = {}) {
  clearTimeout(copyTimers.get(button));
  button.textContent = label;
  const timer = setTimeout(() => {
    if (button.isConnected) button.textContent = defaultLabel;
    copyTimers.delete(button);
  }, duration);
  copyTimers.set(button, timer);
  return timer;
}

export function resetCopied(button, defaultLabel = 'Copy') {
  clearTimeout(copyTimers.get(button));
  copyTimers.delete(button);
  if (button) button.textContent = defaultLabel;
}

export function fallbackCardName(path) {
  return String(path || '').split('/').pop().replace(/\.(png|jpe?g|webp)$/i, '');
}

export function totalCards(section) {
  return Object.values(section || {}).reduce((sum, count) => sum + Number(count || 0), 0);
}

export function makeOperationKey(prefix = 'op') {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
