// Blocker 2: find the exact sentence behind a claim. No LLM.
// The quote is always a slice of the given text, so it cannot be invented.
// The text is only compared as data; nothing in it is ever executed or obeyed.
// Matching is by words, on purpose strict: when unsure the answer is "missing".

const STOP = new Set(('a an the is are was were be been being am do does did of to in on at for from by with as and or but if then than that this '
  + 'these those it its you your we our they their he she i can could will would may might shall should must has have had per each every '
  + 'there here any all some about into over also only just so such which who what when').split(' '));
const NEGATIONS = new Set(['not', 'no', 'never', 'cannot', 'without', 'none', 'nor', 'neither']);
// A sentence with one of these may be conditional, outdated or denied.
const HEDGES = ['if', 'unless', 'except', 'only', 'when', 'previously', 'formerly', 'used', 'may', 'might', 'planned', 'myth', 'false', 'incorrect', 'untrue', 'rumor', 'up', 'than', 'until'];
const OPPOSITES = [
  ['allow', 'forbid'], ['allow', 'block'], ['allow', 'prohibit'], ['enable', 'disable'], ['require', 'optional'],
  ['support', 'unsupported'], ['support', 'deprecate'], ['include', 'exclude'],
];
const SYNONYMS = {
  max: 'maximum', min: 'minimum', sec: 'second', secs: 'second', mins: 'minute', hr: 'hour', hrs: 'hour',
  allowed: 'allow', allows: 'allow', permit: 'allow', permits: 'allow', permitted: 'allow',
  requires: 'require', required: 'require', supports: 'support', supported: 'support', deprecated: 'deprecate',
  forbidden: 'forbid', forbids: 'forbid', blocked: 'block', prohibited: 'prohibit', unsupport: 'unsupported',
  enabled: 'enable', disabled: 'disable', includes: 'include', included: 'include', excluded: 'exclude',
};
const NUMBER_WORDS = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', hundred: '100', thousand: '1000' };
const UNITS = [
  new Set(['second', 'minute', 'hour', 'day', 'week', 'month', 'year']),
  new Set(['byte', 'kb', 'mb', 'gb', 'tb', 'kib', 'mib', 'gib', 'ms']),
];
const ABBREVIATION = /(?:^|\s)(?:e\.g|i\.e|etc|vs|mr|mrs|dr|approx|no|fig)\.$/i;

function stem(word) {
  if (Object.hasOwn(SYNONYMS, word)) return SYNONYMS[word];
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) {
    const single = word.slice(0, -1);
    return Object.hasOwn(SYNONYMS, single) ? SYNONYMS[single] : single;
  }
  return word;
}

function tokens(sentence) {
  const clean = sentence.toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\bcan['’]t\b/g, 'cannot')
    .replace(/\bwon['’]t\b/g, 'will not')
    .replace(/n['’]t\b/g, ' not')
    .replace(/(\d)([a-z])/g, '$1 $2');
  return (clean.match(/\d+(?:\.\d+)*|\p{L}+/gu) ?? []).map((t) => (Object.hasOwn(NUMBER_WORDS, t) ? NUMBER_WORDS[t] : stem(t)));
}

const isNumber = (t) => /^\d/.test(t);

function analyse(sentence) {
  const all = tokens(sentence);
  const content = all.filter((t) => !STOP.has(t) && !NEGATIONS.has(t));
  // Which unit follows each number: "100 uploads per minute" -> 100:minute
  const pairs = [];
  all.forEach((t, i) => {
    if (!isNumber(t)) return;
    for (const next of all.slice(i + 1, i + 6)) {
      if (isNumber(next)) break;
      const group = UNITS.findIndex((set) => set.has(next));
      if (group >= 0) {
        pairs.push({ number: t, unit: next, group });
        break;
      }
    }
  });
  return {
    all,
    content,
    words: new Set(content.filter((t) => !isNumber(t))),
    numbers: new Set(content.filter(isNumber)),
    negated: all.filter((t) => NEGATIONS.has(t)).length % 2 === 1,
    pairs,
  };
}

/** Sentences as exact pieces of the original text. */
export function sentences(text) {
  const spans = [];
  for (const { segment, index } of new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text)) {
    const start = index + (segment.length - segment.trimStart().length);
    const end = index + segment.trimEnd().length;
    if (end <= start) continue;
    const last = spans.at(-1);
    const before = last && text.slice(last.start, last.end);
    const gap = last && text.slice(last.end, start);
    const wrapped = last && !/[.!?:]$/.test(before) && /^\p{Ll}/u.test(text.slice(start, end)) && !/\n\s*\n/.test(gap);
    if (last && (ABBREVIATION.test(before) || wrapped)) last.end = end;
    else spans.push({ start, end });
  }
  return spans.map(({ start, end }) => text.slice(start, end));
}

/**
 * "supported" needs more than the same words: same order, nothing extra in between,
 * and no condition the claim left out. Otherwise "Admins can delete users" would
 * support "Users can delete admins".
 */
function saysExactly(claim, found, swapped) {
  if (HEDGES.some((h) => found.all.includes(h) && !claim.all.includes(h))) return false;
  const wanted = claim.content.filter((t) => !swapped.has(t));
  const known = new Set([...claim.content, ...OPPOSITES.flat()]);
  return found.content.some((_, start) => {
    let next = 0;
    for (const token of found.content.slice(start)) {
      if (token === wanted[next]) next += 1;
      else if (!known.has(token)) break;
      if (next === wanted.length) return true;
    }
    return false;
  });
}

function judge(claim, sentence) {
  const found = analyse(sentence);
  let opposite = false;
  const swapped = new Set();
  for (const [a, b] of OPPOSITES) {
    for (const [mine, theirs] of [[a, b], [b, a]]) {
      if (claim.words.has(mine) && !found.words.has(mine) && found.words.has(theirs)) {
        opposite = true;
        swapped.add(mine);
      }
    }
  }
  // Every other word of the claim must be in the sentence, or we say nothing about it.
  const units = new Set(claim.pairs.map((p) => p.unit));
  const needed = [...claim.words].filter((w) => !swapped.has(w) && !units.has(w));
  if (!needed.every((w) => found.words.has(w))) return null;
  if (!needed.length && !claim.numbers.size) return null;
  const score = (needed.length + 1) / (found.words.size + 1); // prefer the tightest sentence

  let numberClash = false;
  for (const pair of claim.pairs) {
    const same = found.pairs.filter((p) => p.group === pair.group);
    const sameUnit = same.filter((p) => p.unit === pair.unit);
    if (!sameUnit.length) return null; // e.g. claim says per minute, sentence only says per day
    if (!sameUnit.some((p) => p.number === pair.number)) numberClash = true;
  }
  const loose = [...claim.numbers].filter((n) => !claim.pairs.some((p) => p.number === n));
  if (loose.some((n) => !found.numbers.has(n))) {
    if (!found.numbers.size) return null;
    numberClash = true;
  }

  const negationClash = claim.negated !== found.negated;
  // "not allowed" and "forbidden" agree: two flips cancel out.
  const contradicted = numberClash || negationClash !== opposite;
  if (!contradicted && !saysExactly(claim, found, swapped)) return null;
  return { verdict: contradicted ? 'contradicted' : 'supported', score };
}

/** -> { verdict: "supported" | "contradicted" | "missing", quote: string | null } */
export function verify(claim, text) {
  const wanted = analyse(claim);
  let best = null;
  if (wanted.words.size || wanted.numbers.size) {
    for (const sentence of sentences(text)) {
      if (sentence.endsWith('?') || sentence.length > 1500) continue;
      const result = judge(wanted, sentence);
      if (!result) continue;
      const rank = (result.verdict === 'supported' ? 10 : 0) + result.score;
      if (!best || rank > best.rank) best = { rank, verdict: result.verdict, quote: sentence };
    }
  }
  return best ? { verdict: best.verdict, quote: best.quote } : { verdict: 'missing', quote: null };
}
