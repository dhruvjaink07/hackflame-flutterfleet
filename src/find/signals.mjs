// Who wrote this and why (blocker 6: spam looks like an answer).
import { attrs, tokens } from "./text.mjs";

const count = (text, re) => (text.match(re) ?? []).length;

/** 0 = nothing suspicious, 1 = clearly made to rank or to sell. */
export function spamScore({ url = "https://unknown.invalid/", title = "", text = "", html = "", record = false }) {
  const host = new URL(url).hostname;
  let affiliate = 0;
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    // A site's links to itself are not affiliate links, whatever their parameters are called.
    if (!URL.canParse(a.href, url) || new URL(a.href, url).hostname === host) continue;
    if (/\bsponsored\b/i.test(a.rel ?? "") || /[?&](?:tag|aff|affid|aff_id|affiliate|ref|partner|via)=|^(?:https?:)?\/\/[^/]+\/(?:go|recommends|aff)\//i.test(a.href ?? "")) affiliate++;
  }
  // "Best Buy Annual Report 2019" is a record's name, not a "best of 2019" list.
  const listicle = !record && /\b(?:top|best)\s+\d+\b|\b\d+\s+(?:best|top)\b|\bultimate guide\b|\bbest\b.*\b(?:19|20)\d\d\b/i.test(title);
  const discloses = /\b(?:affiliate (?:links?|commission|partner)|(?:may|might) earn (?:a |an )?(?:small )?commission|sponsored (?:post|content))\b/i.test(text);
  const hype = count(text, /\b(?:game[- ]chang\w+|best[- ]in[- ]class|look no further|unparalleled|seamless(?:ly)?|cutting[- ]edge|supercharge|in today's fast[- ]paced|unlock the power|skyrocket)\b/gi);
  return Math.min(1,
    Math.min(0.5, affiliate * 0.17) + (discloses ? 0.35 : 0) + (listicle ? 0.25 : 0) + Math.min(0.3, hype * 0.08));
}

/** 0..1: does the author describe a test they ran, with numbers? */
export function firstHandScore({ text = "" }) {
  const did = count(text, /\b(?:we|i)\s+(?:\w+\s+)?(?:ran|tested|measured|benchmarked|timed|deployed|migrated|compared|built|logged|recorded|observed)\b/gi);
  const method = count(text, /\b(?:our (?:test|results|setup|benchmark|measurements)|test (?:setup|rig|machine)|methodology|raw (?:data|results)|reproduc\w+|sample size|p9[059])\b/gi);
  const numbers = count(text, /\b\d[\d,.]*\s*(?:ms|µs|seconds?|minutes?|jobs?(?:\/s| per| a)?|req\/s|rps|MB|GB|%|percent)(?![a-z])/gi);
  if (!did) return 0;
  return Math.min(1, 0.3 + Math.min(0.3, did * 0.1) + Math.min(0.2, method * 0.1) + Math.min(0.2, numbers * 0.04));
}

/** Records people ask for by type, and the wording only the record itself carries. */
const RECORDS = [
  { ask: /\b(?:opinion|ruling|judg(?:e)?ment|court decision)\b/i, marks: [/delivered the opinion of the court/i, /\b(?:certiorari to|on writ of certiorari|appeal from the)\b/i, /\bjustice \w+,? (?:concurring|dissenting)|\bmr\. justice \w+/i, /\bsyllabus\b/i, /\b(?:petitioner|appellant|plaintiff)s?,? v\./i] },
  { ask: /\b(?:10-?[kq]|8-?k|20-?f|annual report|quarterly report|sec filing)\b/i, marks: [/pursuant to section 13 or 15\(d\)/i, /commission file (?:number|no)/i, /exact name of registrant/i, /\(?mark one\)?/i] },
];

/** The kind of record the query asks for, or null. */
export const recordKind = (query) => RECORDS.find((r) => r.ask.test(query)) ?? null;

/** Is this page the record itself, not an article about it? Two marks, as articles quote one. */
export const isRecord = (kind, { url, text }) => !/(?:^|\.)wikipedia\.org$/.test(new URL(url).hostname) && kind.marks.filter((re) => re.test(text)).length >= 2;

// What projects add to their name to get a domain: djangoproject.com, golang.org.
const NAME_SUFFIX = /^-?(?:project|lang|language|foundation|js|hq|inc|corp)$/;

const OFFICIAL_HOST = /(?:^|\.)(?:gov|mil|edu|int)(?:\.[a-z]{2})?$|(?:^|\.)(?:gouv|gc|admin)\.[a-z]{2}$|(?:^|\.)(?:rfc-editor|ietf|iana|w3|iso|who|aclanthology)\.org$/;
const UGC_HOST = /(?:^|\.)(?:reddit|quora|medium|pinterest|facebook|x|twitter|tiktok|youtube|scribd|coursehero|chegg)\.com$/;

/** First-party or official source for what the query names. */
export function authorityScore(url, queryTerms) {
  const u = new URL(url);
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (UGC_HOST.test(host)) return 0.1;
  if (OFFICIAL_HOST.test(host)) return 1;
  const labels = host.split(".");
  const second = labels.length > 2 && labels.at(-1).length === 2 && labels.at(-2).length <= 3 ? labels.at(-3) : labels.at(-2);
  // "bestbuy" and "tailwindcss" are the named thing; "olympic-museum" is somebody else.
  let rest = second ?? "";
  for (const t of [...queryTerms].sort((a, b) => b.length - a.length)) if (t.length > 2) rest = rest.replace(t, "");
  // A short name such as "go" occurs inside many words, so it must be the whole label.
  const own = (rest !== second && (rest.length <= 3 || NAME_SUFFIX.test(rest))) ||
    queryTerms.some((t) => second === t || (second?.startsWith(t) && NAME_SUFFIX.test(second.slice(t.length))));
  // "AWS Lambda" lives on amazon.com and "Google Cloud Run" on cloud.google.com.
  const subdomain = labels.slice(0, -2).some((l) => l.length > 2 && queryTerms.includes(l));
  if (own || subdomain) return /^(?:docs?|developers?|support|help|learn)\./.test(host) || /\/(?:docs?|pricing|reference|manual)(?:\/|$)/.test(u.pathname) ? 1 : 0.85;
  if (/(?:^|\.)wikipedia\.org$/.test(host)) return 0.65;
  return 0.35;
}

/** Same owner, roughly: blog.example.com and docs.example.com. */
function site(url) {
  const labels = new URL(url).hostname.split(".");
  return labels.slice(labels.length > 2 && labels.at(-1).length === 2 && labels.at(-2).length <= 3 ? -3 : -2).join(".");
}

/** Is most of this text in a script the query does not use? */
export function foreignScript(query, text) {
  const share = (s) => {
    const letters = s.match(/\p{L}/gu)?.length ?? 0;
    return letters ? (s.match(/\p{Script=Latin}/gu)?.length ?? 0) / letters : 1;
  };
  return share(query) > 0.5 && share(String(text).slice(0, 5000)) < 0.6;
}

function shingles(text) {
  const w = tokens(text).slice(0, 3000);
  const set = new Set();
  for (let i = 0; i + 5 <= w.length; i++) set.add(w.slice(i, i + 5).join(" "));
  return set;
}

/**
 * Pages that share a large part of their sentences are one source, not several.
 * Returns, for each page, the index of the page it copies, or null.
 */
export function findCopies(pages) {
  const sets = pages.map((p) => shingles(p.text ?? ""));
  const copyOf = pages.map(() => null);
  // The least spammy, then the most official, then the earliest, page of a group counts as the original.
  const order = pages.map((_, i) => i).sort((a, b) =>
    (pages[a].spam ?? 0) - (pages[b].spam ?? 0) || (pages[b].authority ?? 0) - (pages[a].authority ?? 0) || String(pages[a].date ?? "9").localeCompare(String(pages[b].date ?? "9")) ||
    /\.(?:md|txt)$/.test(pages[a].url) - /\.(?:md|txt)$/.test(pages[b].url) || a - b);
  order.forEach((i, pos) => {
    if (sets[i].size < 20) return;
    for (const j of order.slice(0, pos)) {
      if (copyOf[j] !== null || sets[j].size < 20) continue;
      let shared = 0;
      for (const s of sets[i]) if (sets[j].has(s)) shared++;
      // An owner may reuse its own words; only a near-identical page is a repeat there.
      const limit = site(pages[i].url) === site(pages[j].url) ? 0.95 : 0.4;
      if (shared / Math.min(sets[i].size, sets[j].size) >= limit) { copyOf[i] = j; return; }
    }
  });
  return copyOf;
}
