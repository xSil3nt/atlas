import { el } from './dom.js';

function createShell(title, closeLabel = 'Close') {
  const headingId = `atlas-modal-title-${Math.random().toString(36).slice(2, 9)}`;
  const closeBtn = el('button', { type: 'button', className: 'atlas-modal-x', text: '×', 'aria-label': closeLabel });
  const heading = el('h2', { id: headingId, text: title });
  const head = el('header', { className: 'atlas-dialog-heading' }, [heading, closeBtn]);
  const dialog = el('dialog', { className: 'atlas-dialog atlas-modal', 'aria-labelledby': headingId }, [head]);
  return { dialog, closeBtn };
}

function wireModalDismiss(dialog, closeBtn, cancelBtn, cancelValue, resolve) {
  let settled = false;
  const finish = result => {
    if (settled) return;
    settled = true;
    if (dialog.open) dialog.close();
    dialog.remove();
    resolve(result);
  };
  cancelBtn.addEventListener('click', () => finish(cancelValue));
  closeBtn.addEventListener('click', () => finish(cancelValue));
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX >= right ||
        event.clientY < top || event.clientY >= bottom) {
      finish(cancelValue);
    }
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    finish(cancelValue);
  });
  return finish;
}

export function confirmDialog({
  title = 'Confirm action',
  message = '',
  details = null,
  warning = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
} = {}) {
  return new Promise(resolve => {
    const { dialog, closeBtn } = createShell(title);
    const body = el('div', { className: 'atlas-modal-body' });

    if (message) body.append(el('p', { className: 'atlas-modal-message', text: message }));
    if (Array.isArray(details)) {
      const items = details.filter(Boolean);
      if (items.length) {
        body.append(el('ul', { className: 'atlas-modal-details' }, items.map(item => el('li', { text: item }))));
      }
    } else if (typeof details === 'string' && details.trim()) {
      body.append(el('div', { className: 'atlas-modal-details-box', text: details }));
    }
    if (warning) body.append(el('p', { className: 'atlas-modal-warning', text: warning }));

    const cancelBtn = el('button', { type: 'button', className: 'atlas-ghost', text: cancelLabel });
    const confirmBtn = el('button', { type: 'button', className: danger ? 'atlas-danger' : 'atlas-primary', text: confirmLabel });
    const actions = el('div', { className: 'atlas-dialog-actions atlas-modal-actions' }, [cancelBtn, confirmBtn]);
    dialog.append(body, actions);

    const finish = wireModalDismiss(dialog, closeBtn, cancelBtn, false, resolve);
    confirmBtn.addEventListener('click', () => finish(true));

    document.body.append(dialog);
    dialog.showModal();
    (danger ? cancelBtn : confirmBtn).focus();
  });
}

export function chooseDialog({
  title = 'Choose an option',
  message = '',
  label = 'Options',
  options = [],
  value = '',
  confirmLabel = 'Save',
  cancelLabel = 'Cancel',
} = {}) {
  return new Promise(resolve => {
    const { dialog, closeBtn } = createShell(title);
    const list = el('div', { className: 'atlas-modal-radio-list' });
    let firstRadio = null;

    for (const option of options) {
      const radio = el('input', {
        type: 'radio',
        name: 'choice',
        value: option.value,
        checked: option.value === value,
        required: true,
      });
      const copy = el('span', { className: 'atlas-modal-radio-copy' }, [
        el('strong', { text: option.label }),
        option.detail ? el('small', { text: option.detail }) : null,
      ]);
      list.append(el('label', { className: 'atlas-modal-radio-card' }, [radio, copy]));
      firstRadio ||= radio;
    }

    const group = el('fieldset', { className: 'atlas-modal-radio-group' }, [
      el('legend', { text: label }),
      list,
    ]);
    const cancelBtn = el('button', { type: 'button', className: 'atlas-ghost', text: cancelLabel });
    const submitBtn = el('button', { type: 'submit', className: 'atlas-primary', text: confirmLabel });
    const actions = el('div', { className: 'atlas-dialog-actions atlas-modal-actions' }, [cancelBtn, submitBtn]);
    const form = el('form', { className: 'atlas-modal-form' }, [
      message ? el('p', { className: 'atlas-modal-message', text: message }) : null,
      group,
      actions,
    ]);
    dialog.append(form);

    const finish = wireModalDismiss(dialog, closeBtn, cancelBtn, null, resolve);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const picked = form.querySelector('input[name="choice"]:checked');
      finish(picked ? picked.value : null);
    });

    document.body.append(dialog);
    dialog.showModal();
    (form.querySelector('input[name="choice"]:checked') || firstRadio)?.focus();
  });
}
