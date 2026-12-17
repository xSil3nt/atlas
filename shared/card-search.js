export const searchFields = {
  t: "type", type: "type",
  n: "name", name: "name",
  o: "abilityText", oracle: "abilityText", text: "abilityText",
  a: "artist", artist: "artist",
  trait: "keywords",
  subtype: "subtypes", r: "rarity", rarity: "rarity",
};

export const searchResources = {
  blood: "Blood", bl: "Blood", heart: "Heart", h: "Heart",
  brain: "Brain", br: "Brain", soul: "Soul", s: "Soul", eye: "Eye", e: "Eye",
};

export const searchStats = {
  cost: "cost", c: "cost",
  might: "might", m: "might",
  vigor: "vigor", v: "vigor",
};

export const searchFlags = ["multi", "peculiar", "common", "corpse"];

export function totalCardCost(card) {
  return Object.values(card?.cost ?? {}).reduce((total, amount) => total + Number(amount || 0), 0);
}

const tokenize = /-?(?:[a-z]+:)?"(?:\\["\\]|[^"])*(?:"|$)|-?\(|\)|[^\s()"]+/gi;
const fieldTerm = /^([a-z]+):(.+)$/;
const numericTerm = /^([a-z]+)(<=|>=|=|<|>)(-?\d+)$/;

function words(text) {
  return text.split(/[^a-z0-9]+/);
}

function matchesCardType(card, query) {
  const type = (card.type ?? "").toLowerCase();
  return type === query || words(type).includes(query);
}

function compareNumber(actual, operator, value) {
  switch (operator) {
    case "<": return actual < value;
    case ">": return actual > value;
    case "<=": return actual <= value;
    case ">=": return actual >= value;
    case "=": return actual === value;
  }
}

function matchFlag(card, flag) {
  switch (flag) {
    case "multi": return (card.resources?.length ?? 0) > 1 || card.group === "Multi";
    case "peculiar": return card.rarity === "Peculiar" || card.resourceType === "peculiar" || card.type === "Peculiar Corpse";
    case "common": return card.rarity === "Common" || card.resourceType === "common" || card.type === "Common Corpse";
    case "corpse": return card.deck === "corpse";
    default: return false;
  }
}

function compileTerm(token, context = {}) {
  const negated = token.startsWith("-");
  const term = (negated ? token.slice(1) : token).toLowerCase();
  if (!term) return null;

  const numeric = term.match(numericTerm);
  const scoped = term.match(fieldTerm);
  const prefix = scoped?.[1];
  const isSpecial = prefix === "is" || prefix === "in";
  const field = scoped && Object.hasOwn(searchFields, prefix) ? searchFields[prefix] : null;
  const rawValue = field || isSpecial ? scoped[2] : term;
  const value = rawValue.replace(/^"|"$/g, "").replace(/\\(["\\])/g, "$1");
  const incompletePrefix = term.endsWith(":") && (Object.hasOwn(searchFields, term.slice(0, -1)) || term === "is:" || term === "in:");
  if (!value || (!field && !isSpecial && incompletePrefix)) return null;

  let matches;
  if (numeric && Object.hasOwn(searchResources, numeric[1])) {
    const resource = searchResources[numeric[1]];
    const target = Number(numeric[3]);
    matches = card => compareNumber(card.cost?.[resource] ?? 0, numeric[2], target);
  } else if (numeric && Object.hasOwn(searchStats, numeric[1])) {
    const stat = searchStats[numeric[1]];
    const target = Number(numeric[3]);
    if (stat === "cost") {
      matches = card => compareNumber(totalCardCost(card), numeric[2], target);
    } else {
      matches = card => card[stat] != null && compareNumber(card[stat], numeric[2], target);
    }
  } else if (prefix === "is") {
    matches = card => matchFlag(card, value);
  } else if (prefix === "in") {
    matches = value === "deck" ? (card => Boolean(context.isInDeck?.(card))) : (() => false);
  } else if (field === "type") {
    matches = card => matchesCardType(card, value);
  } else if (field) {
    const phrase = value.replace(/\s+/g, " ");
    matches = card => [card[field]].flat().some(entry => String(entry ?? "").toLowerCase().replace(/\s+/g, " ").includes(phrase));
  } else {
    matches = card => {
      const text = [card.name, card.type, card.artist, card.abilityText, ...(card.subtypes ?? []), ...(card.keywords ?? [])]
        .filter(Boolean).join(" ").toLowerCase();
      return value.includes(" ") ? text.includes(value) : words(text).some(word => word.startsWith(value));
    };
  }
  return negated ? card => !matches(card) : matches;
}

export function searchTokenAt(query, caret) {
  for (const match of query.matchAll(tokenize)) {
    const start = match.index;
    const end = start + match[0].length;
    if (start > caret) break;
    if (caret <= end && !["(", "-(", ")"].includes(match[0])) {
      return { start, end, prefix: query.slice(start, caret) };
    }
  }
  return { start: caret, end: caret, prefix: "" };
}

export function compileCardSearch(query, context = {}) {
  const tokens = (query.match(tokenize) ?? []).values();

  // AND (including a space between terms) binds more tightly than OR.
  function readGroup() {
    const alternatives = [];
    let terms = [];
    for (const token of tokens) {
      if (token === ")") break;
      if (token === "AND") continue;
      if (token === "OR") {
        if (terms.length) alternatives.push(terms);
        terms = [];
        continue;
      }
      const group = token === "(" || token === "-(";
      const matches = group ? readGroup() : compileTerm(token, context);
      if (matches) terms.push(token === "-(" ? card => !matches(card) : matches);
    }
    if (terms.length) alternatives.push(terms);
    if (!alternatives.length) return null;
    return card => alternatives.some(group => group.every(matches => matches(card)));
  }

  return readGroup();
}
