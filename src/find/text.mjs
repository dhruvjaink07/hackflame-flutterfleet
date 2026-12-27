// Small text and HTML helpers shared by the /find modules. No dependencies.

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
};

export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? whole;
    const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  });
}

export const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/** Visible-ish text of an HTML fragment, on one line. */
export function htmlToText(html) {
  return squash(decodeEntities(
    String(html ?? "")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  ));
}

export function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

const STOP = new Set(("a an and are as at be been by can did do does for from had has have how i if in into is it its me my " +
  "of on or our should than that the their them there these this those to us use used was we were what when where which who " +
  "whom whose why will with would you your one two give answer please using per any each both not").split(" "));

export function stem(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && /(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

/** "FY2019" holds a year, and "10-K" is one word: a form number. */
function split(s) {
  return String(s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/\bfy(?=\d)/g, "fy ").replace(/\b(\d{1,2})-([a-z])\b/g, "$1$2").match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function tokens(s) {
  return split(s).map(stem);
}

/** Words that carry meaning, first occurrence order. */
export function terms(s) {
  return [...new Set(split(s).filter((w) => !STOP.has(w) && (w.length > 1 || /\d/.test(w))).map(stem))];
}

/**
 * The part of a question that names what to look for. "Answer in millions of
 * dollars" and a claim to be checked describe the answer, not the page.
 */
export function focus(question) {
  const text = squash(question).replace(/\b(?:for|makes?) (?:this|the) claim:?\s*["“][^"”]*["”]/gi, "").replace(/\bAnswer supported or contradicted\b.*$/i, "");
  const parts = text.split(/(?<=[\p{L}\d)]{3}[.?!])\s+(?=[A-Z])/u);
  const kept = parts.filter((s, i) => i === 0 || !/^(?:answer|give|do not|don['’]t|use|cite|report|label|quote|name|return|for each)\b/i.test(s));
  return squash(kept.join(" ")) || squash(question);
}

const NOT_A_NAME = new Set(("per from the in on as of under using use read does what which how who when where if is are was a an and for consolidated balance sheet sheets " +
  "statement statements financial position form annual report january february march april may june july august september october november december").split(" "));

/** Names and numbers in a question: "France", "Barcelona", "1992". Lower-case questions have none. */
export function namesIn(question) {
  const words = squash(question).replace(/['’]s\b/g, "").match(/[\p{L}\p{N}][\p{L}\p{N}.&-]*/gu) ?? [];
  return [...new Set(words.map((w) => w.replace(/[.&-]+$/, "")).filter((w) => /^(?:\p{Lu}|(?:19|20)\d\d$)/u.test(w) && w.length > 2 && !NOT_A_NAME.has(w.toLowerCase())))];
}

/** Cut to `max` characters without splitting a surrogate pair. */
export function clip(s, max) {
  const t = squash(s);
  return t.length <= max ? t : t.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export function canonicalUrl(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|gclid$|fbclid$|msclkid$)/i.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch {
    return null;
  }
}
