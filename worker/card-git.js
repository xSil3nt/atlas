import { CARDS_BRANCH, CARDS_OWNER, CARDS_REPO, isCatalogSha } from '../shared/cards-source.js';

const apiRoot = `https://api.github.com/repos/${CARDS_OWNER}/${CARDS_REPO}`;
const appRoot = 'https://api.github.com/app/installations';
const apiVersion = '2022-11-28';
const encoder = new TextEncoder();

export const ATLAS_COMMITTER = Object.freeze({ name: 'lifestitchr-atlas[bot]', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });

function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function pemBytes(pem) {
  const body = /^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----([\s\S]+)-----END \1-----$/.exec(pem.trim());
  if (!body) throw new Error('GitHub App private key must be a PEM file.');
  const key = Uint8Array.from(atob(body[2].replace(/\s/g, '')), char => char.charCodeAt(0));
  if (body[1] === 'PRIVATE KEY') return key;

  // GitHub delivers PKCS#1 PEM. Web Crypto expects a PKCS#8 sequence.
  const algorithm = [0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7,
    0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  if (key.length < 256 || key.length > 65000) throw new Error('Invalid GitHub App RSA key.');
  const octets = [0x04, 0x82, key.length >>> 8, key.length & 255];
  const size = algorithm.length + octets.length + key.length;
  const wrapped = new Uint8Array(size + 4);
  wrapped.set([0x30, 0x82, size >>> 8, size & 255, ...algorithm, ...octets]);
  wrapped.set(key, wrapped.length - key.length);
  return wrapped;
}

export async function createInstallationToken(env, { fetchImpl = fetch, now = Date.now } = {}) {
  const appId = String(env.GITHUB_APP_ID ?? '');
  const installationId = String(env.GITHUB_INSTALLATION_ID ?? '');
  const privateKey = String(env.GITHUB_APP_PRIVATE_KEY ?? '').replaceAll('\\n', '\n');
  if (!/^\d+$/.test(appId) || !/^\d+$/.test(installationId) || !privateKey) {
    throw new Error('GitHub App configuration is incomplete.');
  }

  const issuedAt = Math.floor(now() / 1000) - 30;
  const header = base64url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = base64url(encoder.encode(JSON.stringify({
    iat: issuedAt,
    exp: issuedAt + 8 * 60,
    iss: appId,
  })));
  const unsigned = `${header}.${claims}`;
  const key = await crypto.subtle.importKey('pkcs8', pemBytes(privateKey), {
    name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256',
  }, false, ['sign']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned));
  const jwt = `${unsigned}.${base64url(new Uint8Array(signature))}`;
  const response = await fetchImpl(`${appRoot}/${installationId}/access_tokens`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': apiVersion,
      'User-Agent': 'Lifestitchr-Atlas',
    },
    body: JSON.stringify({
      repositories: [CARDS_REPO],
      permissions: { contents: 'write' },
    }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.token !== 'string') throw githubError(response, result);
  return { token: result.token, expiresAt: result.expires_at };
}

function githubError(response, body) {
  const message = typeof body?.message === 'string' ? body.message : 'GitHub request failed.';
  const error = new Error(message);
  error.status = response.status;
  error.documentationUrl = body?.documentation_url;
  return error;
}

async function request(path, token, { fetchImpl = fetch, method = 'GET', body, signal } = {}) {
  const response = await fetchImpl(`${apiRoot}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': apiVersion,
      'User-Agent': 'Lifestitchr-Atlas',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal ?? AbortSignal.timeout(8000),
  });
  const result = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw githubError(response, result);
  return result;
}

export async function readCardHead(token, options = {}) {
  const result = await request(`/git/ref/heads/${CARDS_BRANCH}`, token, options);
  return result?.object?.sha;
}

function safePath(path) {
  if (typeof path !== 'string' || path.startsWith('/') || path.includes('\\') || path.normalize('NFC') !== path) return false;
  const segments = path.split('/');
  if (segments.some(part => !part || part === '.' || part === '..')) return false;
  return path === 'metadata.json' || path.startsWith('cards/')
    || /^(?:Blood|Heart|Brain|Soul|Eye|Multi|Resource)\//.test(path);
}

export async function readCardFile(token, path, ref = CARDS_BRANCH, options = {}) {
  if (!safePath(path)) throw new Error('Card file path is not allowed.');
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  const query = new URLSearchParams({ ref: ref ?? CARDS_BRANCH });
  return request(`/contents/${encodedPath}?${query}`, token, options);
}

export async function readCardTreePaths(token, ref, options = {}) {
  if (!isCatalogSha(ref)) throw new Error('A valid catalog revision is required.');
  const result = await request(`/git/trees/${ref}?recursive=1`, token, options);
  if (result?.truncated || !Array.isArray(result?.tree)) throw new Error('The card repository tree could not be read safely.');
  return new Set(result.tree.filter(entry => entry.type === 'blob').map(entry => entry.path));
}

export async function createCardBlob(token, bytes, options = {}) {
  let encoded;
  if (typeof bytes.toBase64 === 'function') encoded = bytes.toBase64();
  else {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    encoded = btoa(binary);
  }
  const result = await request('/git/blobs', token, {
    ...options, method: 'POST', body: { content: encoded, encoding: 'base64' },
  });
  return result.sha;
}

function fileContent(value) {
  if (value && typeof value.contentBase64 === 'string') return { contentBase64: value.contentBase64 };
  if (typeof value === 'string') return { content: value, encoding: 'utf-8' };
  if (value && typeof value.content === 'string') return { content: value.content, encoding: value.encoding ?? 'utf-8' };
  if (value && typeof value.sha === 'string') return { sha: value.sha, mode: value.mode ?? '100644', type: 'blob' };
  throw new Error('Each card change must contain file content, a blob SHA, or null for removal.');
}

function cleanGitName(value, fallback) {
  const cleaned = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.,:;"'\\]+|[.,:;"'\\]+$/g, '')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function cleanGitEmail(value, fallback) {
  const cleaned = String(value ?? '').trim();
  if (cleaned.length <= 254 && /^[^\s<>@\u0000-\u001f\u007f]+@[^\s<>@\u0000-\u001f\u007f]+$/.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

export async function prepareCardCommit({ token, baseSha, changes, message, author, committer, fetchImpl = fetch }) {
  if (!isCatalogSha(baseSha)) throw new Error('A valid base catalog revision is required.');
  if (!token) throw new Error('A GitHub installation token is required.');
  if (typeof message !== 'string' || !message.trim() || message.length > 120) throw new Error('A short commit message is required.');
  const entries = Array.isArray(changes) ? changes : Object.entries(changes ?? {}).map(([path, value]) => ({ path, value }));
  if (!entries.length || entries.length > 100) throw new Error('Provide between 1 and 100 card file changes.');
  const normalized = await Promise.all(entries.map(async entry => {
    const path = entry.path;
    const value = Object.hasOwn(entry, 'value') ? entry.value : entry.content;
    if (!safePath(path)) throw new Error('Card file path is not allowed.');
    const blobEntry = { path, mode: '100644', type: 'blob' };
    if (value === null) return { ...blobEntry, sha: null };
    const file = fileContent(value);
    if (file.contentBase64 !== undefined || file.encoding === 'base64') {
      const blob = await request('/git/blobs', token, {
        fetchImpl, method: 'POST', body: { content: file.contentBase64 ?? file.content, encoding: 'base64' },
      });
      return { ...blobEntry, sha: blob.sha };
    }
    if (file.content !== undefined) {
      if (file.encoding !== 'utf-8') throw new Error('Card file encoding is not supported.');
      return { ...blobEntry, content: file.content };
    }
    return { ...blobEntry, sha: file.sha, mode: file.mode };
  }));

  const headSha = await readCardHead(token, { fetchImpl });
  if (headSha !== baseSha) {
    const error = new Error('The card repository changed. Reload the catalog and review your edits.');
    error.status = 409;
    error.currentSha = headSha;
    throw error;
  }
  const base = await request(`/git/commits/${baseSha}`, token, { fetchImpl });
  const tree = await request('/git/trees', token, {
    fetchImpl, method: 'POST', body: { base_tree: base.tree.sha, tree: normalized },
  });
  const commitBody = { message: message.trim(), tree: tree.sha, parents: [baseSha] };
  if (author) {
    commitBody.author = {
      name: cleanGitName(author.name, 'Atlas admin'),
      email: cleanGitEmail(author.email, ATLAS_COMMITTER.email),
    };
    commitBody.committer = {
      name: cleanGitName(committer?.name, ATLAS_COMMITTER.name),
      email: cleanGitEmail(committer?.email, ATLAS_COMMITTER.email),
    };
  } else if (committer) {
    commitBody.committer = {
      name: cleanGitName(committer.name, ATLAS_COMMITTER.name),
      email: cleanGitEmail(committer.email, ATLAS_COMMITTER.email),
    };
  }
  const commit = await request('/git/commits', token, {
    fetchImpl,
    method: 'POST',
    body: commitBody,
  });
  return { baseSha, commitSha: commit.sha, treeSha: tree.sha, message: message.trim() };
}

export async function advanceCardRef(token, commitSha, { fetchImpl = fetch } = {}) {
  if (!isCatalogSha(commitSha)) throw new Error('A valid candidate commit is required.');
  const ref = await request(`/git/refs/heads/${CARDS_BRANCH}`, token, {
    fetchImpl, method: 'PATCH', body: { sha: commitSha, force: false },
  });
  return ref.object.sha;
}

export async function isCommitOnBranch(token, commitSha, headSha, options = {}) {
  if (!isCatalogSha(commitSha) || !isCatalogSha(headSha)) return false;
  const result = await request(`/compare/${commitSha}...${headSha}`, token, options);
  return result?.status === 'ahead' || result?.status === 'identical';
}
