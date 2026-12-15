import { accountRequest, atlasAccount } from './account-menu.js';
import { el, isAdminUser, pill } from './dom.js';

function selectField(label, choices, value) {
  const select = el('select', {}, choices.map(([choice, title]) => (
    el('option', { value: choice, text: title, selected: choice === value })
  )));
  return {
    wrapper: el('label', { className: 'admin-accounts-field' }, [el('span', { text: label }), select]),
    select,
  };
}

export function mountAdminAccounts(root, request = accountRequest) {
  if (!root) throw new Error('Admin accounts needs a mount element.');
  let stopped = false;
  let cursor = '';
  let loading = false;
  let allUsers = [];
  let filterKind = 'all';
  const openEditors = new Set();
  const openDeletes = new Set();
  const openAudits = new Set();

  root.replaceChildren();
  root.classList.add('atlas-panel', 'admin-accounts');

  const status = el('p', { className: 'admin-accounts-status', role: 'status' });
  const header = el('div', { className: 'admin-accounts-header' }, [el('h1', { text: 'Accounts' }), status]);

  const search = el('input', { type: 'search', placeholder: 'Search by name or Discord ID', 'aria-label': 'Search accounts' });
  const filterButtons = [['all', 'All'], ['admin', 'Admins']].map(([id, text]) => (
    el('button', {
      type: 'button',
      text,
      dataset: { filter: id },
      'aria-pressed': String(id === 'all'),
      onClick: () => {
        filterKind = id;
        for (const button of filterButtons) button.setAttribute('aria-pressed', String(button.dataset.filter === id));
        renderList();
      },
    })
  ));
  const filterBar = el('div', { className: 'atlas-segmented', role: 'group', 'aria-label': 'Filter accounts' }, filterButtons);
  const toolbar = el('div', { className: 'admin-accounts-toolbar' }, [search, filterBar]);

  const list = el('div', { className: 'admin-accounts-list' });
  const more = el('button', { type: 'button', className: 'atlas-ghost', text: 'Load more', hidden: true, onClick: () => load(true) });
  root.append(header, toolbar, list, more);

  function setStatus(message, error = false) {
    status.textContent = message;
    status.dataset.state = error ? 'error' : '';
  }

  function renderUser(user) {
    let row = el('section', { className: 'admin-account-row' });
    const displayName = user.name || user.display_name || 'Atlas user';
    const role = String(user.role || 'user').toLowerCase();

    const details = el('div', { className: 'admin-account-details' }, [
      el('span', { text: `Discord ID: ${user.discord_id || 'Unavailable'}` }),
      user.created_at ? el('span', { text: `Joined: ${new Date(user.created_at * 1000).toLocaleDateString()}` }) : null,
    ]);
    const summary = el('div', { className: 'admin-account-summary' }, [
      el('strong', { text: displayName }),
      role === 'admin' ? pill('Admin', 'accent') : el('span', { className: 'admin-account-meta', text: 'User' }),
      details,
    ]);

    const replaceRow = () => {
      const previous = row;
      row = renderUser(user);
      previous.replaceWith(row);
    };

    const controls = el('div', { className: 'admin-account-actions' });
    controls.append(el('button', {
      type: 'button',
      text: openEditors.has(user.id) ? 'Cancel edit' : 'Edit account',
      onClick: () => {
        if (openEditors.has(user.id)) openEditors.delete(user.id);
        else { openEditors.add(user.id); openDeletes.delete(user.id); }
        replaceRow();
      },
    }));

    if (user.id !== atlasAccount()?.id) {
      controls.append(el('button', {
        type: 'button',
        className: 'atlas-danger-ghost',
        text: openDeletes.has(user.id) ? 'Cancel delete' : 'Delete account',
        onClick: () => {
          if (openDeletes.has(user.id)) openDeletes.delete(user.id);
          else { openDeletes.add(user.id); openEditors.delete(user.id); }
          replaceRow();
        },
      }));
    }

    controls.append(el('button', {
      type: 'button',
      className: 'atlas-ghost',
      text: openAudits.has(user.id) ? 'Hide audit' : 'View audit',
      onClick: async () => {
        if (openAudits.has(user.id)) {
          openAudits.delete(user.id);
          replaceRow();
          return;
        }
        openAudits.add(user.id);
        replaceRow();
        const audit = row.querySelector('.admin-account-audit');
        audit.textContent = 'Loading audit…';
        try {
          const result = await request(`/api/admin/account-audit?account=${encodeURIComponent(user.id)}`);
          if (stopped || !audit.isConnected) return;
          audit.replaceChildren();
          if (!result.entries?.length) audit.append(el('p', { text: 'No access changes.' }));
          for (const entry of result.entries || []) {
            const info = typeof entry.details === 'string' ? JSON.parse(entry.details) : entry.details;
            const date = entry.created_at ? new Date(entry.created_at * 1000).toLocaleString() : '';
            audit.append(el('div', { className: 'admin-account-audit-item' }, [
              date ? el('small', { text: date }) : null,
              pill(info.role === 'admin' ? 'Admin' : 'User', info.role === 'admin' ? 'accent' : 'muted'),
              info.name && info.previousName !== info.name ? el('span', { text: `Name: ${info.previousName} → ${info.name}` }) : null,
              info.reason ? el('span', { text: info.reason }) : null,
            ]));
          }
        } catch (error) {
          if (audit.isConnected) audit.textContent = error.message;
        }
      },
    }));
    row.append(summary, controls);

    if (openEditors.has(user.id)) {
      const roleField = selectField('Role', [['user', 'User'], ['admin', 'Admin']], role);
      const nameInput = el('input', { value: displayName, maxlength: 80, required: true });
      const nameField = el('label', { className: 'admin-accounts-field' }, [el('span', { text: 'Display name' }), nameInput]);
      const save = el('button', { type: 'submit', className: 'atlas-primary', text: 'Save changes' });
      const form = el('form', { className: 'admin-account-edit' }, [nameField, roleField.wrapper, save]);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        save.disabled = true;
        setStatus('Saving account…');
        try {
          await request(`/api/admin/accounts/${encodeURIComponent(user.id)}`, {
            method: 'PATCH',
            body: { role: roleField.select.value, name: nameInput.value.trim() },
          });
          openEditors.delete(user.id);
          setStatus('Account saved.');
          await load(false);
        } catch (error) {
          setStatus(error.message, true);
          save.disabled = false;
        }
      });
      row.append(form);
    }

    if (openDeletes.has(user.id)) {
      const cancel = el('button', {
        type: 'button',
        text: 'Cancel',
        onClick: () => {
          openDeletes.delete(user.id);
          replaceRow();
        },
      });
      const confirmBtn = el('button', {
        type: 'button',
        className: 'atlas-danger',
        text: 'Delete permanently',
        onClick: async () => {
          confirmBtn.disabled = true;
          cancel.disabled = true;
          setStatus('Deleting account…');
          try {
            await request(`/api/admin/accounts/${encodeURIComponent(user.id)}`, {
              method: 'DELETE',
              body: { confirm: 'delete' },
            });
            openDeletes.delete(user.id);
            openEditors.delete(user.id);
            openAudits.delete(user.id);
            setStatus('Account deleted.');
            await load(false);
          } catch (error) {
            setStatus(error.message, true);
            confirmBtn.disabled = false;
            cancel.disabled = false;
          }
        },
      });
      const box = el('div', { className: 'admin-account-delete' }, [
        el('p', { text: `Delete ${displayName}'s account, saved decks, and open tournament signups? Past tournament history will be anonymized.` }),
        el('div', { className: 'admin-account-delete-actions' }, [cancel, confirmBtn]),
      ]);
      row.append(box);
    }

    if (openAudits.has(user.id)) row.append(el('div', { className: 'admin-account-audit', text: 'Loading audit…' }));
    return row;
  }

  function renderList() {
    const query = search.value.trim().toLocaleLowerCase();
    const visible = allUsers.filter(user => {
      const name = (user.name || user.display_name || 'Atlas user').toLocaleLowerCase();
      if (query && !name.includes(query) && !(user.discord_id || '').includes(query)) return false;
      if (filterKind === 'admin' && !isAdminUser(user)) return false;
      return true;
    });
    list.replaceChildren();
    if (!visible.length && allUsers.length) {
      list.append(el('p', { text: 'No matching accounts.' }));
      return;
    }
    for (const user of visible) list.append(renderUser(user));
  }

  async function load(append) {
    if (loading || stopped) return;
    loading = true;
    more.disabled = true;
    if (!append) { cursor = ''; allUsers = []; list.replaceChildren(); }
    try {
      if (!isAdminUser(atlasAccount())) {
        setStatus('Admin access required.', true);
        more.hidden = true;
        return;
      }
      const result = await request(`/api/admin/accounts${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`);
      if (stopped) return;
      allUsers.push(...(result.users || []));
      cursor = result.after || '';
      more.hidden = !cursor;
      renderList();
      setStatus(`${allUsers.length} account${allUsers.length === 1 ? '' : 's'}`);
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      loading = false;
      more.disabled = false;
    }
  }

  search.addEventListener('input', renderList);
  load(false);
  return () => { stopped = true; root.replaceChildren(); };
}
