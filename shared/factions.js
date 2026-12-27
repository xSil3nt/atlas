export const factions = [
  ['Vitaleum', ['Heart', 'Brain']],
  ['Hyperion Syndicate', ['Brain', 'Soul']],
  ['Motley Troupe', ['Soul', 'Eye']],
  ['Red Tide', ['Eye', 'Heart']],
  ['The Coda', ['Heart', 'Soul']],
  ['Order of Eternity', ['Brain', 'Eye']],
  ['Titanocracy', ['Blood']],
  ['Children of Regulus', null],
];

export function matchesFaction(card, organs) {
  const { resources } = card;
  // Blood is also used by unaffiliated cards. Only Colossal Titans qualify.
  if (organs?.[0] === 'Blood' && !(card.subtypes?.includes('Titan') && card.keywords?.includes('Colossal'))) return false;
  if (!organs) return resources.filter(r => r !== 'Blood').length >= 3;
  return resources.length === organs.length && organs.every(r => resources.includes(r));
}
