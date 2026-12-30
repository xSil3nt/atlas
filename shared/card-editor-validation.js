import { buildCardCatalog, MAIN_GROUPS } from './catalog.js';
import { catalogFrom, rarities } from '../packs/src/pack.js';

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const MAIN_GROUP_SET = new Set(MAIN_GROUPS);
const RARITY_SET = new Set(rarities);
const CORPSE_TYPES = new Set(['Common Corpse', 'Peculiar Corpse']);
const FORBIDDEN_FILES = new Set(['metadata.json', 'mainback.png', 'resback.png']);

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

export function inspectPng(value) {
  const bytes = asBytes(value);
  if (!bytes || bytes.length < 24 || !PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    throw new Error('Artwork must be a valid PNG.');
  }
  if (bytes.length > 1_048_576) {
    throw new Error('PNG artwork must be no larger than 1 MB.');
  }
  if (String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') {
    throw new Error('PNG is missing its image header.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!width || !height || width > 8192 || height > 8192 || width * height > 40_000_000) {
    throw new Error('PNG dimensions must be between 1 and 8192 pixels, with no more than 40 megapixels.');
  }
  return { width, height };
}

const normalizedPath = path => path.normalize('NFC').toLowerCase();

export function validateCardPath(path, existingPaths = []) {
  const errors = [];
  if (typeof path !== 'string' || !path || path !== path.trim()) return ['Enter an image path.'];
  if (
    path.includes('\\')
    || path.startsWith('/')
    || /^[a-z][a-z0-9+.-]*:/i.test(path)
    || /[\u0000-\u001f\u007f]/.test(path)
    || path.split('/').some(part => !part || part === '.' || part === '..')
  ) {
    errors.push('Image path must be a safe repository-relative path.');
    return errors;
  }
  if (path.normalize('NFC') !== path) errors.push('Image paths must use Unicode NFC normalization.');
  if (!/\.png$/i.test(path)) errors.push('Card artwork paths must end in .png.');
  if (FORBIDDEN_FILES.has(path.toLowerCase())) errors.push('That path is reserved for catalog or card-back files.');
  if (path.split('/').length < 2) errors.push('Place card artwork inside its group folder.');
  const collision = existingPaths.find(
    existing => typeof existing === 'string' && normalizedPath(existing) === normalizedPath(path) && existing !== path,
  );
  if (collision) errors.push(`Image path collides with existing artwork: ${collision}.`);
  return errors;
}

const cardsOf = metadata => (Array.isArray(metadata) ? metadata : metadata?.cards);

export function validateCardCatalog(metadata, { partial = false } = {}) {
  const errors = [];
  const cards = cardsOf(metadata);
  if (!Array.isArray(cards)) return ['Catalog metadata must contain a cards array.'];
  const paths = [];

  cards.forEach((card, index) => {
    const at = `Card ${index + 1}`;
    if (!card || typeof card !== 'object' || Array.isArray(card)) {
      errors.push(`${at} must be an object.`);
      return;
    }
    if (typeof card.name !== 'string' || !card.name.trim()) errors.push(`${at} needs a name.`);
    if (typeof card.id !== 'string') errors.push(`${at} needs a printed ID.`);
    if (typeof card.path !== 'string') errors.push(`${at} needs an image path.`);
    else {
      errors.push(...validateCardPath(card.path, paths).map(error => `${at}: ${error}`));
      paths.push(card.path);
    }
    if (!['main', 'corpse'].includes(card.deck)) errors.push(`${at} must be a main or corpse card.`);
    if (card.deck === 'main' && !MAIN_GROUP_SET.has(card.group)) errors.push(`${at} has an invalid main group.`);
    if (card.deck === 'corpse' && (card.group !== 'Resource' || !CORPSE_TYPES.has(card.type))) {
      errors.push(`${at} has an invalid corpse classification.`);
    }
    if (!RARITY_SET.has(card.rarity)) errors.push(`${at} has an invalid rarity.`);
    if (card.cost !== undefined) {
      if (!card.cost || typeof card.cost !== 'object' || Array.isArray(card.cost)) {
        errors.push(`${at} cost must be an object.`);
      } else {
        for (const [resource, cost] of Object.entries(card.cost)) {
          if (!resource.trim() || !Number.isInteger(cost) || cost < 0) {
            errors.push(`${at} costs must be whole numbers (0 or higher).`);
          }
        }
      }
    }
    for (const field of ['resources', 'subtypes', 'keywords']) {
      if (card[field] !== undefined && (!Array.isArray(card[field]) || card[field].some(item => typeof item !== 'string'))) {
        errors.push(`${at} ${field} must be a list of text values.`);
      }
    }
    for (const field of ['might', 'vigor']) {
      if (card[field] !== undefined && card[field] !== null && !Number.isInteger(card[field])) {
        errors.push(`${at} ${field} must be a whole number.`);
      }
    }
  });

  if (partial || errors.length) return [...new Set(errors)];
  try {
    const built = buildCardCatalog(metadata, path => path);
    catalogFrom({ ...built, cards: [...Object.values(built.decks).flat(), ...built.resources] });
  } catch (error) {
    errors.push(error.message);
  }
  return [...new Set(errors)];
}

export function validateCardChanges(original, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return ['Changes must be a file map.'];
  const errors = [];
  let candidate = original;
  const metadataText = changes['metadata.json'];
  if (metadataText !== undefined && metadataText !== null) {
    try {
      candidate = JSON.parse(metadataText);
    } catch {
      errors.push('metadata.json must contain valid JSON.');
    }
  }
  if (!errors.length && candidate) errors.push(...validateCardCatalog(candidate));
  const paths = cardsOf(candidate)?.map(card => card?.path).filter(path => typeof path === 'string') ?? [];
  for (const [path, content] of Object.entries(changes)) {
    if (path === 'metadata.json') continue;
    errors.push(...validateCardPath(path, paths.filter(existing => existing !== path)));
    if (content !== null && typeof content !== 'string') errors.push(`${path} must contain UTF-8 text or null.`);
  }
  return [...new Set(errors)];
}

export function findDuplicateCardNames(metadata) {
  const seen = new Set();
  const duplicates = new Set();
  for (const card of cardsOf(metadata) ?? []) {
    if (typeof card?.name !== 'string') continue;
    const key = card.name.normalize('NFC').toLocaleLowerCase();
    if (seen.has(key)) duplicates.add(card.name);
    seen.add(key);
  }
  return [...duplicates];
}
