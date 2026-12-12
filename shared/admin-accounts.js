import { accountRequest, atlasAccount } from './account-menu.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const button = (label, action) => {
  const node = el('button', '', label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
};

function selectField(label, choices, value) {
  const wrapper = el('label', 'admin-accounts-field');
  wrapper.append(el('span', '', label));
  const select = document.createElement('select');
  for (const [choice, title] of choices) {
    const option = el('option', '', title);
    option.value = choice;
    option.selected = choice === value;
    select.append(option);
  }
  wrapper.append(select);
  return select;
}

export function mountAdminAccounts(root, request = accountRequest) {
  if (!root) throw new Error('Admin accounts needs a mount element.');
  let stopped = false;
  let cursor = '';
  let loading = false;
  const openEditors = new Set();
  const openAudits = new Set();

  root.replaceChildren();
  root.classList.add('atlas-panel', 'admin-accounts');
  const title = el('h1', '', 'Accounts');
  const status = el('p', 'admin-accounts-status');
  status.setAttribute('role', 'status');
  const list = el('div', 'admin-accounts-list');
  const more = button('Load more accounts', () => load(true));
  root.append(title, status, list, more);

  function setStatus(message, error = false) {
    status.textContent = message;
    status.dataset.state = error ? 'error' : '';
  }

  function renderUser(user) {
    let row = el('section', 'admin-account-row');
    const summary = el('div', 'admin-account-summary');
    const name = el('strong', '', user.name || user.display_name || 'Atlas user');
    const role = String(user.role || 'user').toLowerCase();
    const state = user.status === 'suspended' ? 'Suspended' : 'Active';
    summary.append(name, el('span', '', role === 'admin' ? 'Admin' : 'User'), el('span', '', state));
    const controls = el('div', 'admin-account-actions');
    controls.append(button(openEditors.has(user.id) ? 'Cancel edit' : 'Edit access', () => {
      openEditors.has(user.id) ? openEditors.delete(user.id) : openEditors.add(user.id);
      const previous = row;
      row = renderUser(user);
      previous.replaceWith(row);
    }));
    controls.append(button(openAudits.has(user.id) ? 'Hide audit' : 'View audit', async () => {
      if (openAudits.has(user.id)) {
        openAudits.delete(user.id);
        const previous = row;
        row = renderUser(user);
        previous.replaceWith(row);
        return;
      }
      openAudits.add(user.id);
      const previous = row;
      row = renderUser(user);
      previous.replaceWith(row);
      const audit = row.querySelector('.admin-account-audit');
      audit.textContent = 'Loading audit…';
      try {
        const result = await request(`/api/admin/account-audit?account=${encodeURIComponent(user.id)}`);
        if (stopped || !audit.isConnected) return;
        audit.replaceChildren();
        if (!result.entries?.length) audit.textContent = 'No access changes recorded.';
        for (const entry of result.entries || []) {
          const details = typeof entry.details === 'string' ? JSON.parse(entry.details) : entry.details;
          const summaryText = `${details.role === 'admin' ? 'Admin' : 'User'}, ${details.status === 'suspended' ? 'suspended' : 'active'}`;
          const reason = details.reason ? ` — ${details.reason}` : '';
          const date = entry.created_at ? new Date(entry.created_at * 1000).toLocaleString() : '';
          audit.append(el('p', '', [date, summaryText + reason].filter(Boolean).join(': ')));
        }
      } catch (error) {
        if (audit.isConnected) audit.textContent = error.message;
      }
    }));
    row.append(summary, controls);

    if (openEditors.has(user.id)) {
      const form = el('form', 'admin-account-edit');
      const roleSelect = selectField('Role', [['user', 'User'], ['admin', 'Admin']], role);
      const statusSelect = selectField('Status', [['active', 'Active'], ['suspended', 'Suspended']], user.status || 'active');
      const reasonLabel = el('label', 'admin-accounts-field');
      reasonLabel.append(el('span', '', 'Reason'));
      const reasonInput = document.createElement('input');
      reasonInput.name = 'reason'; reasonInput.type = 'text'; reasonInput.maxLength = 300; reasonInput.required = true;
      reasonLabel.append(reasonInput);
      const save = el('button', '', 'Save access'); save.type = 'submit';
      form.append(roleSelect.parentElement, statusSelect.parentElement, reasonLabel, save);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        save.disabled = true;
        setStatus('Saving account access…');
        try {
          await request(`/api/admin/accounts/${encodeURIComponent(user.id)}`, {
            method: 'PATCH', body: { role: roleSelect.value, status: statusSelect.value, reason: reasonInput.value.trim() },
          });
          openEditors.delete(user.id);
          setStatus('Account access saved.');
          await load(false);
        } catch (error) {
          setStatus(error.message, true);
          save.disabled = false;
        }
      });
      row.append(form);
    }

    if (openAudits.has(user.id)) row.append(el('div', 'admin-account-audit', 'Loading audit…'));
    return row;
  }

  async function load(append) {
    if (loading || stopped) return;
    loading = true;
    more.disabled = true;
    if (!append) { cursor = ''; list.replaceChildren(); }
    try {
      if (!['admin', 'Admin'].includes(atlasAccount()?.role)) {
        setStatus('Admin access is required to manage accounts.', true);
        more.hidden = true;
        return;
      }
      const result = await request(`/api/admin/accounts${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`);
      if (stopped) return;
      for (const user of result.users || []) list.append(renderUser(user));
      cursor = result.after || '';
      more.hidden = !cursor;
      setStatus(`${list.children.length} account${list.children.length === 1 ? '' : 's'}`);
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      loading = false;
      more.disabled = false;
    }
  }

  load(false);
  return () => { stopped = true; root.replaceChildren(); };
}
