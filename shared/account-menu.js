let account = null;

export async function accountRequest(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (method !== 'GET' && account?.csrf) headers['X-Atlas-CSRF'] = account.csrf;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw Error(result?.error || 'Atlas is temporarily unavailable.');
  return result;
}

export function atlasAccount() { return account?.user ?? null; }

async function mountAccount() {
  const button = document.getElementById('account-toggle');
  const dialog = document.getElementById('account-dialog');
  const signIn = document.getElementById('discord-signin');
  const controls = document.getElementById('account-controls');
  const name = document.getElementById('account-name');
  const status = document.getElementById('account-status');
  const avatar = document.getElementById('account-avatar');
  const params = new URLSearchParams(location.search);
  const signin = params.get('signin');

  function render() {
    signIn.hidden = Boolean(account?.user);
    controls.hidden = !account?.user;
    button.textContent = account?.user ? 'Account' : 'Sign in';
    name.value = account?.user?.name ?? '';
    avatar.value = '';
    document.dispatchEvent(new CustomEvent('atlas-account-change', { detail: atlasAccount() }));
  }

  try {
    account = await accountRequest('/api/me');
  } catch {
    return;
  }
  button.hidden = false;
  render();
  button.addEventListener('click', () => {
    const returnPath = location.pathname + location.search + location.hash;
    signIn.href = '/api/auth/discord?' + new URLSearchParams({ return: returnPath });
    dialog.showModal();
  });
  const failures = {
    expired: 'Sign-in expired. Try again.',
    unavailable: 'Discord sign-in is unavailable. Try again later.',
    suspended: 'This account is suspended.',
    cancelled: 'Discord sign-in was cancelled.',
  };
  if (failures[signin]) {
    params.delete('signin');
    const query = params.size ? '?' + params : '';
    history.replaceState(history.state, '', location.pathname + query + location.hash);
    status.textContent = failures[signin];
    button.click();
  }

  controls.addEventListener('submit', async event => {
    event.preventDefault();
    const action = event.submitter?.value;
    status.textContent = '';
    try {
      if (action === 'logout') {
        await accountRequest('/api/logout', { method: 'POST' });
        account = null;
        render();
        dialog.close();
      } else if (action === 'delete') {
        if (!window.confirm('Delete your Atlas account and anonymize your event history?')) return;
        await accountRequest('/api/account', { method: 'DELETE', body: { confirm: 'delete' } });
        account = null;
        render();
        dialog.close();
      } else {
        const body = { name: name.value };
        if (avatar.value) body.avatar = avatar.value === 'none' ? null : avatar.value;
        account.user = (await accountRequest('/api/account', { method: 'PATCH', body })).user;
        render();
        status.textContent = 'Profile saved.';
      }
    } catch (error) {
      status.textContent = error.message;
    }
  });
}

mountAccount();
