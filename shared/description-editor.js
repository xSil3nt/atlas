import { el, renderTextWithTokens } from './dom.js';

const LIMIT = 2000;

// Selection and history offsets count the saved text, including the brackets.
function textOf(node) {
  if (node.nodeName === 'IMG') return '<' + node.alt.toLowerCase() + '>';
  if (node.nodeType === Node.TEXT_NODE) return node.data;
  return Array.from(node.childNodes, textOf).join('');
}

export function descriptionEditor(label, placeholder, className = '') {
  const field = el('div', {
    className: ('description-editor ' + className).trim(),
    contenteditable: 'plaintext-only', role: 'textbox', 'aria-multiline': 'true',
    'aria-label': label, 'data-placeholder': placeholder,
  });
  const undo = [], redo = [];
  let value = '', before, composing = false;

  function snapshot() {
    const selection = window.getSelection();
    const range = selection.rangeCount && selection.getRangeAt(0);
    if (!range || !field.contains(range.commonAncestorContainer)) {
      return { value, start: value.length, end: value.length };
    }
    const prefix = range.cloneRange();
    prefix.selectNodeContents(field);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = textOf(prefix.cloneContents()).length;
    return { value, start, end: start + textOf(range.cloneContents()).length };
  }

  function point(offset) {
    let index = 0;
    for (const node of field.childNodes) {
      const size = textOf(node).length;
      if (offset <= size) {
        if (node.nodeType === Node.TEXT_NODE) return [node, offset];
        return [field, index + Number(offset > 0)];
      }
      offset -= size;
      index++;
    }
    return [field, index];
  }

  function render(next, start, end = start) {
    value = next;
    renderTextWithTokens(field, value);
    if (value.endsWith('\n')) field.append(el('br'));
    if (start !== undefined) {
      window.getSelection().setBaseAndExtent(...point(start), ...point(end));
    }
  }

  function change(previous, next, caret) {
    if (previous.value !== next) {
      undo.push(previous);
      if (undo.length > 100) undo.shift();
      redo.length = 0;
    }
    render(next, caret);
    before = null;
  }

  function insert(text) {
    const state = snapshot();
    const { start, end } = state;
    const room = LIMIT - value.length + end - start;
    const part = text.replace(/\r\n?/g, '\n').slice(0, room).replace(/[\uD800-\uDBFF]$/, '');
    change(state, value.slice(0, start) + part + value.slice(end), start + part.length);
  }

  function restore(forward) {
    const state = (forward ? redo : undo).pop();
    if (!state) return;
    (forward ? undo : redo).push(snapshot());
    render(state.value, state.start, state.end);
    before = null;
  }

  // Native undo cannot track text nodes replaced with icons.
  field.addEventListener('keydown', event => {
    if (event.isComposing || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      restore(key === 'y' || event.shiftKey);
    }
  });
  field.addEventListener('beforeinput', event => {
    if (composing || event.isComposing) return;
    const type = event.inputType;
    if (type === 'historyUndo' || type === 'historyRedo') {
      event.preventDefault();
      restore(type === 'historyRedo');
    } else if (type === 'insertParagraph' || type === 'insertLineBreak') {
      event.preventDefault();
      insert('\n');
    } else {
      before = snapshot();
    }
  });

  function sync() {
    const next = textOf(field);
    const previous = before || { value, start: value.length, end: value.length };
    if (next.length > LIMIT) {
      render(value, previous.start, previous.end);
      before = null;
      return;
    }
    change(previous, next, snapshot().start);
  }
  field.addEventListener('compositionstart', () => {
    before = snapshot();
    composing = true;
  });
  field.addEventListener('compositionend', () => {
    composing = false;
    sync();
  });
  field.addEventListener('input', () => { if (!composing) sync(); });
  field.addEventListener('paste', event => {
    event.preventDefault();
    insert(event.clipboardData.getData('text/plain'));
  });
  field.addEventListener('drop', event => event.preventDefault());
  for (const type of ['copy', 'cut']) {
    field.addEventListener(type, event => {
      const { start, end } = snapshot();
      if (start === end) return;
      event.preventDefault();
      event.clipboardData.setData('text/plain', value.slice(start, end));
      if (type === 'cut') insert('');
    });
  }

  return Object.defineProperty(field, 'value', {
    get: () => value,
    set(text) {
      undo.length = redo.length = 0;
      before = null;
      render(text);
    },
  });
}
