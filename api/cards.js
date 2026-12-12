import { forward, isPreview } from './preview.js';
import { buildCardCatalog } from '../shared/catalog.js';
import { repoUrl as rawUrl } from '../shared/cards-source.js';

export { buildCardCatalog };

export default async function handler(req, res) {
  if (isPreview(process.env)) return forward(req, res, 'cards');
  let meta;
  try {
    const r = await fetch(rawUrl('metadata.json'), { headers: { Accept: 'application/json' } });
    if (!r.ok) {
      const body = await r.text();
      return res.status(502).json({ error: `metadata fetch ${r.status}`, detail: body });
    }
    meta = await r.json();
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }

  let catalog;
  try {
    catalog = buildCardCatalog(meta, rawUrl);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }

  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  return res.status(200).json(catalog);
}
