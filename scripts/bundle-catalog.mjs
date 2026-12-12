import { existsSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildCardCatalog } from '../shared/catalog.js';
import { catalogFrom } from '../packs/src/pack.js';
import { bundledCardUrl, CARDS_OWNER, CARDS_REPO, FALLBACK_SHA, isCatalogSha } from '../shared/cards-source.js';

const root = resolve(import.meta.dirname, '..');
const cache = join(root, '.atlas-catalog', FALLBACK_SHA);
const index = join(cache, 'catalog-fallback.json');
if (!isCatalogSha(FALLBACK_SHA)) throw Error('Invalid fallback catalog revision.');

if (!existsSync(index)) {
  const temp = mkdtempSync(join(tmpdir(), 'atlas-catalog-'));
  try {
    const archive = await fetch(`https://codeload.github.com/${CARDS_OWNER}/${CARDS_REPO}/tar.gz/${FALLBACK_SHA}`, {
      signal: AbortSignal.timeout(90000),
    });
    if (!archive.ok) throw Error(`Catalog download returned HTTP ${archive.status}.`);
    const tarball = join(temp, 'catalog.tar.gz');
    writeFileSync(tarball, new Uint8Array(await archive.arrayBuffer()));
    execFileSync('tar', ['-xzf', tarball, '-C', temp]);
    const source = join(temp, `${CARDS_REPO}-${FALLBACK_SHA}`);
    const metadata = JSON.parse(readFileSync(join(source, 'metadata.json'), 'utf8'));
    const catalog = buildCardCatalog(metadata, bundledCardUrl);
    const cards = catalogFrom(catalog);
    for (const path of [...cards.map(card => card.path), 'mainback.png', 'resback.png']) {
      const parts = path.split('/');
      if (parts.some(part => !part || part === '.' || part === '..' || part.includes(':'))) {
        throw Error(`Unsafe catalog path: ${path}`);
      }
      const destination = join(cache, 'catalog-art', ...parts);
      mkdirSync(resolve(destination, '..'), { recursive: true });
      cpSync(join(source, ...parts), destination);
    }
    writeFileSync(index, JSON.stringify({ ...catalog, sha: FALLBACK_SHA, stale: true }));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
cpSync(cache, join(root, 'dist'), { recursive: true });
