import { isAdminUser } from './dom.js';
import { onThemeCommit, setThemePreference } from './theme-engine.js';

let account = null;
let signout;
let themeSyncTimer = null;

export function setSignoutHandler(handler) { signout = handler; }

export function atlasFetch(path, options = {}) {
  const headers = new Headers(options.headers);
  if (options.method && options.method !== 'GET' && account?.csrf) headers.set('X-Atlas-CSRF', account.csrf);
  return fetch(path, { ...options, headers });
}

export async function accountRequest(path, { method = 'GET', body, headers = {} } = {}) {
  const requestHeaders = new Headers(headers);
  const binary = body instanceof Blob;
  if (body !== undefined && !binary) requestHeaders.set('Content-Type', 'application/json');
  const response = await atlasFetch(path, {
    method, headers: requestHeaders, body: body === undefined || binary ? body : JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw Object.assign(Error(result?.error || 'Atlas is temporarily unavailable.'), { status: response.status, data: result });
  }
  return result;
}

export function atlasAccount() { return account?.user ?? null; }

const DEFAULT_USER_SVG = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="6.5" r="2.5"/><path d="M5 16v-1.5a5 5 0 0 1 10 0V16"/></svg>';

function appendInitial(target, user) {
  const span = document.createElement('span');
  span.className = 'account-avatar-initial';
  span.textContent = (user.name || 'A').trim().slice(0, 1).toUpperCase();
  target.append(span);
}

function renderAvatarVisual(target, user) {
  if (!target) return;
  target.replaceChildren();
  if (!user) {
    target.innerHTML = DEFAULT_USER_SVG;
    return;
  }
  if (user.avatar) {
    const img = document.createElement('img');
    img.src = user.avatar;
    img.alt = '';
    img.addEventListener('error', () => {
      img.remove();
      appendInitial(target, user);
    });
    target.append(img);
    return;
  }
  appendInitial(target, user);
}

async function mountAccount() {
  const button = document.getElementById('account-toggle');
  const dialog = document.getElementById('account-dialog');
  const signIn = document.getElementById('discord-signin');
  const profileCard = document.getElementById('account-profile-preview');
  const profileAvatar = document.getElementById('account-profile-avatar');
  const profileName = document.getElementById('account-profile-name');
  const profileRole = document.getElementById('account-profile-role');
  const controls = document.getElementById('account-controls');
  const name = document.getElementById('account-name');
  const status = document.getElementById('account-status');
  const githubSection = document.getElementById('account-github');
  const githubStatus = document.getElementById('account-github-status');
  const githubAction = document.getElementById('account-github-action');
  let github = null;
  const params = new URLSearchParams(location.search);
  const signin = params.get('signin');

  function render() {
    const user = account?.user ?? null;
    const isAdmin = isAdminUser(user);
    signIn.hidden = Boolean(user);
    if (profileCard) profileCard.hidden = !user;
    controls.hidden = !user;
    githubSection.hidden = !isAdmin;
    if (isAdmin) {
      githubStatus.textContent = github?.login ? `Connected as ${github.login}` : 'Connect GitHub to credit your card edits.';
      githubAction.textContent = github?.login ? 'Disconnect GitHub' : 'Connect GitHub';
      githubAction.disabled = !github || (!github.login && !github.available);
      if (github && !github.available && !github.login) githubStatus.textContent = 'GitHub linking is not configured yet.';
    }

    const labelNode = button.querySelector('.account-toggle-label');
    if (labelNode) labelNode.textContent = user ? (user.name || 'Account') : 'Sign in';
    button.setAttribute('aria-label', user ? 'Account' : 'Sign in with Discord');
    button.dataset.signedIn = user ? 'true' : 'false';
    renderAvatarVisual(button.querySelector('.account-avatar-slot'), user);

    if (user) {
      renderAvatarVisual(profileAvatar, user);
      if (profileName) profileName.textContent = user.name || 'Atlas user';
      if (profileRole) {
        profileRole.hidden = !isAdmin;
        profileRole.textContent = 'Admin';
        profileRole.dataset.tone = 'accent';
      }
    }

    const adminMenu = document.getElementById('atlas-menu');
    adminMenu.hidden = !isAdmin;
    if (adminMenu.hidden) adminMenu.open = false;
    name.value = user?.name ?? '';
    document.dispatchEvent(new CustomEvent('atlas-account-change', { detail: atlasAccount() }));
  }

  try {
    account = await accountRequest('/api/me');
  } catch {
    return;
  }
  if (account?.user?.theme) {
    setThemePreference(account.user.theme, { persist: true, notify: false });
  }
  onThemeCommit(pref => {
    if (!account?.user) return;
    clearTimeout(themeSyncTimer);
    themeSyncTimer = setTimeout(async () => {
      if (!account?.user) return;
      try {
        const result = await accountRequest('/api/account', { method: 'PATCH', body: { theme: pref } });
        if (result?.user && account) account.user = result.user;
      } catch (error) {
        console.warn('Could not sync theme preference.', error);
      }
    }, 500);
  });
  button.hidden = false;
  render();
  async function loadGithub() {
    if (!isAdminUser(account?.user)) return;
    try { github = await accountRequest('/api/account/github'); render(); }
    catch { githubStatus.textContent = 'Could not load GitHub connection.'; }
  }
  await loadGithub();
  githubAction.addEventListener('click', async () => {
    githubAction.disabled = true;
    try {
      if (github?.login) { await accountRequest('/api/account/github', { method: 'DELETE' }); await loadGithub(); }
      else {
        const returnPath = location.pathname + location.search + location.hash;
        const result = await accountRequest('/api/account/github/connect?' + new URLSearchParams({ return: returnPath }), { method: 'POST' });
        location.assign(result.url);
      }
    } catch (error) { githubStatus.textContent = error.message; githubAction.disabled = false; }
  });
  const githubResult = params.get('github');
  if (githubResult) {
    params.delete('github');
    history.replaceState(history.state, '', location.pathname + (params.size ? '?' + params : '') + location.hash);
    status.textContent = ({ connected: 'GitHub connected.', cancelled: 'GitHub connection cancelled.', expired: 'GitHub connection expired. Try again.', unavailable: 'GitHub connection unavailable.', 'already-linked': 'That GitHub account is already connected to another Atlas account.' })[githubResult] || 'GitHub connection unavailable.';
    dialog.showModal();
  }
  function discordSignInUrl() {
    const returnPath = location.pathname + location.search + location.hash;
    return '/api/auth/discord?' + new URLSearchParams({ return: returnPath });
  }
  button.addEventListener('click', () => {
    if (account?.user) {
      status.textContent = '';
      dialog.showModal();
    } else {
      location.assign(discordSignInUrl());
    }
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => button.focus());
  const failures = {
    expired: 'Sign-in expired. Try again.',
    unavailable: 'Discord sign-in unavailable.',
    cancelled: 'Sign-in cancelled.',
  };
  if (failures[signin]) {
    params.delete('signin');
    const query = params.size ? '?' + params : '';
    history.replaceState(history.state, '', location.pathname + query + location.hash);
    status.textContent = failures[signin];
    signIn.href = discordSignInUrl();
    dialog.showModal();
  }

  controls.addEventListener('submit', async event => {
    event.preventDefault();
    const action = event.submitter?.value;
    status.textContent = '';
    try {
      if (action === 'logout') {
        const previousId = account?.user?.id;
        dialog.close();
        if (signout && !await signout.prepareSignout()) return;
        await accountRequest('/api/logout', { method: 'POST' });
        signout?.clearAccountCache(previousId);
        account = null;
        render();
      } else {
        const body = { name: name.value };
        account.user = (await accountRequest('/api/account', { method: 'PATCH', body })).user;
        render();
        status.textContent = 'Profile saved.';
      }
    } catch (error) {
      status.textContent = error.message;
      if (!dialog.open) dialog.showModal();
    }
  });
}

export const accountReady = mountAccount();
