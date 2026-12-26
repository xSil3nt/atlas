export const CARDS_OWNER = 'xSil3nt';
export const CARDS_REPO = 'lifestitchr-cards';
export const CARDS_BRANCH = 'main';
export const CARDS_BASE = `https://raw.githubusercontent.com/${CARDS_OWNER}/${CARDS_REPO}/${CARDS_BRANCH}/`;
export const repoUrl = path => CARDS_BASE + path.replaceAll('\\', '/').normalize('NFC').split('/').map(encodeURIComponent).join('/');
export const FALLBACK_SHA = '70c6b923544fa2d36b6db104b97583c2a6628e37';
export const isCatalogSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
export const pinnedCardUrl = (sha, path) => repoUrl(path).replace(`/${CARDS_BRANCH}/`, `/${sha}/`);
export const bundledCardUrl = path => '/catalog-art/' + repoUrl(path).slice(CARDS_BASE.length);
