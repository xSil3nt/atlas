export const MAIN_GROUPS = ['Blood', 'Heart', 'Brain', 'Soul', 'Eye', 'Multi'];
export const RESOURCES = ['Blood', 'Heart', 'Brain', 'Soul', 'Eye'];
export const MAX_ATLAS_UPLOAD_BYTES = 4_400_000;

const CORPSE_TYPES = { 'Common Corpse': 'common', 'Peculiar Corpse': 'peculiar' };

function legacyCard(card) {
  if (typeof card?.path !== 'string') return card;
  const [group, subtype] = card.path.split('/');
  const corpse = group === 'Resource';
  return {
    ...card,
    deck: corpse ? 'corpse' : 'main',
    group,
    ...(corpse ? { type: subtype === 'Peculiar' ? 'Peculiar Corpse' : 'Common Corpse' } : {}),
  };
}

export function buildCardCatalog(metadata, imageUrl) {
  const cards = Array.isArray(metadata) ? metadata.map(legacyCard) : metadata?.cards;
  if (!Array.isArray(cards)) throw new Error('metadata must contain a cards array');

  const decks = Object.fromEntries(MAIN_GROUPS.map(group => [group, []]));
  const resources = [];

  for (const [index, card] of cards.entries()) {
    const invalid = reason => {
      throw new Error(`Invalid metadata card ${index + 1}: ${reason}`);
    };
    if (!card || typeof card.name !== 'string' || !card.name.trim()) invalid('missing name');
    if (typeof card.path !== 'string' || !card.path.trim()) invalid('missing image path');

    const enriched = { ...card, folder: card.group, url: imageUrl(card.path) };
    if (Array.isArray(card.subtypes)) {
      enriched.subtypes = card.subtypes.filter(subtype => typeof subtype !== 'string' || subtype.trim() !== '&');
    }
    if (card.deck === 'corpse') {
      if (card.group !== 'Resource') invalid('corpse group must be Resource');
      if (!Object.hasOwn(CORPSE_TYPES, card.type)) invalid('unknown corpse type');
      // Copy limits follow the printed corpse type rather than rarity.
      enriched.resourceType = CORPSE_TYPES[card.type];
      resources.push(enriched);
    } else if (card.deck === 'main') {
      if (!MAIN_GROUPS.includes(card.group)) invalid('unknown main group');
      decks[card.group].push(enriched);
    } else {
      invalid('deck must be main or corpse');
    }
  }

  for (const groupCards of Object.values(decks)) {
    groupCards.sort((a, b) => a.name.localeCompare(b.name));
  }
  resources.sort((a, b) => {
    if (a.resourceType !== b.resourceType) return a.resourceType === 'common' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    decks,
    resources,
    backs: { main: imageUrl('mainback.png'), resource: imageUrl('resback.png') },
  };
}
