import { HttpError } from './http.js';

export const pathKey = path => path.normalize('NFC').toLocaleLowerCase('en-US');

export function cardPathChanges(previous, next, move) {
  const before = new Set(previous.cards.map(card => card.path));
  const after = new Set(next.cards.map(card => card.path));
  const added = [...after].filter(path => !before.has(path));
  const removed = [...before].filter(path => !after.has(path));
  if (added.length + removed.length > 40) {
    throw new HttpError(400, 'Change at most 40 artwork paths in a save.');
  }
  if (move != null && (!removed.includes(move.from) || !added.includes(move.to))) {
    throw new HttpError(422, 'A move must name an old and a new artwork path in this change.');
  }
  return {
    added,
    retired: removed.map(path => ({ path, movedTo: move?.from === path ? move.to : null })),
  };
}
