// POST /find. Usage from the server:
//   import { createFind, FindError } from "./src/find/index.mjs";
//   const find = createFind();
//   reply(await find(body));   // { results: [...] }, or throws FindError { code, message }
import { ageDays, compareVersions, countDates, docsForVersion, fiscalYears, hostVersions, pageDate, isPlanned, saysOutdated, versionsOf, yearsIn } from "./dates.mjs";
import { fetchText } from "./net.mjs";
import { siteSearch, webProviders } from "./providers.mjs";
import { roleProfile, roleQuery, roleScore } from "./roles.mjs";
import { authorityScore, findCopies, foreignScript, firstHandScore, isRecord, recordKind, spamScore } from "./signals.mjs";
import { canonicalUrl, clip, focus, htmlToText, terms, tokens } from "./text.mjs";

export class FindError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const SEARCH_MS = 7000;
const TOTAL_MS = 13_000; // the benchmark stops at 20 seconds
const READ_PAGES = 14;
const CACHE_MS = 10 * 60_000;

function validate(body) {
  const bad = (message) => { throw new FindError("unsupported", message); };
  if (!body || typeof body !== "object") bad("Expected a JSON object.");
  if (body.contract !== undefined && body.contract !== "agent-search/1") bad("Unknown contract.");
  if (typeof body.query !== "string" || !body.query.trim()) bad("query must be a non-empty string.");
  if (body.role != null && typeof body.role !== "string") bad("role must be a string or null.");
  const maxAge = body.freshness?.max_age_days ?? null;
  if (body.freshness != null && !(Number.isInteger(maxAge) && maxAge > 0)) bad("freshness.max_age_days must be a positive integer.");
  const searchUrl = body.source?.search_url ?? null;
  if (searchUrl !== null && !canonicalUrl(searchUrl)) bad("source.search_url must be an HTTP(S) URL.");
  return { query: body.query.trim(), topic: focus(body.query), role: body.role ?? null, maxAge, searchUrl, cookie: typeof body.account?.cookie === "string" ? body.account.cookie : "" };
}

// Words that say what to do with the subject, or what kind of page is wanted, but never name it.
const TIME_WORDS = new Set(terms("latest newest current currently today now recent recently"));
const KIND_WORDS = new Set([...TIME_WORDS, ...terms("release releases date dates version versions lts stable history schedule list opinion ruling judgment decision " +
  "annual quarterly report filing 10-K 10-Q 8-K 20-F fy fiscal year month week review reviews best top guide tutorial docs documentation official")]);

// "Best" can start a company's name, so it still counts when matching a domain.
const NOT_NAMES = new Set([...KIND_WORDS].filter((t) => t !== "best" && t !== "top"));

function describe(query) {
  const all = terms(query);
  const subject = all.filter((t) => !KIND_WORDS.has(t) && !/^\d+$/.test(t));
  const record = recordKind(query);
  return {
    terms: all,
    // "Best Buy" loses "best" here, so a query of kind words alone keeps them all.
    subject: subject.length ? subject : all,
    record,
    names: all.filter((t) => !NOT_NAMES.has(t)),
    years: yearsIn(query),
    fiscal: /\bfy\s?'?\d|\bfiscal\b/i.test(query),
    lts: /\b(?:lts|long[- ]term support)\b/i.test(query),
    wantsNew: /\b(?:latest|newest|current(?:ly)?|today|now|recent(?:ly)?|this (?:year|month|week)|up[- ]to[- ]date)\b/i.test(query),
    howTo: /\b(?:how to|install|set ?up|add|configure|upgrade|migrate|docs|documentation|tutorial|api|cli|sdk)\b/i.test(query),
    // Someone after a named record is not asking for advice, even from "Best Buy".
    advice: !record && /\b(?:best|which|should|recommend\w*|compar\w+|vs|versus|review|choose|worth)\b/i.test(query),
  };
}

function counts(list) {
  const map = new Map();
  for (const t of list) map.set(t, (map.get(t) ?? 0) + 1);
  return map;
}

/** Share of the query's words found, rarer words counting more, title counting most. */
function relevance(page, q, idf) {
  let got = 0;
  let all = 0;
  for (const t of q.terms) {
    const w = idf.get(t);
    const n = page.bodyCounts.get(t) ?? 0;
    const body = n ? n / (n + 1.5) : 0;
    // A page that lists dates answers "dates" without having to use the word.
    if (t === "date" && page.datesListed >= 3) {
      got += w;
      all += w;
      continue;
    }
    got += w * Math.min(1, (page.titleTokens.has(t) || page.opening?.has(t) ? 0.6 : 0) + (page.urlTokens.has(t) ? 0.15 : 0) + body * 0.6);
    all += w;
  }
  return all ? got / all : 0;
}

export function createFind({ fetchPage, providers = webProviders, allowPrivate = false, now = () => Date.now(), log = () => {} } = {}) {
  const cache = new Map();
  const readPage = fetchPage ?? ((url, options) => fetchText(url, { ...options, allowPrivate }));

  async function cached(key, make) {
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = make();
    cache.set(key, { value, until: Date.now() + CACHE_MS });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    try {
      return await value;
    } catch (error) {
      if (cache.get(key)?.value === value) cache.delete(key);
      throw error;
    }
  }

  async function gather(req, q, profile, signal) {
    const pool = new Map();
    const add = (items, weight) => items.forEach((item, rank) => {
      const url = canonicalUrl(item.url);
      if (!url) return;
      const old = pool.get(url) ?? { url, title: "", snippet: "", date: null, prior: 0 };
      pool.set(url, { ...old, title: old.title || item.title, snippet: old.snippet || item.snippet, date: old.date ?? item.date, official: old.official || item.official, named: old.named || item.named, prior: old.prior + weight / (rank + 8) });
    });
    const searches = [];
    const queries = [[req.topic, 1]];
    if (profile?.search) queries.push([roleQuery(profile, req.topic), 1]);
    if (req.searchUrl) {
      // Signed-in replies stay out of the shared cache.
      for (const [query, weight] of queries) searches.push({ name: "site", weight, run: () => siteSearch(req.searchUrl, query, { signal, cookie: req.cookie, allowPrivate }), key: req.cookie ? null : `site ${req.searchUrl} ${query}` });
    } else {
      for (const p of providers()) {
        for (const [query, weight] of p.once ? queries.slice(0, 1) : queries) {
          searches.push({ name: p.name, weight: weight * p.weight, run: () => p.search(p.name === "standards" ? req.query : query, { signal }), key: `${p.name} ${p.name === "standards" ? req.query : query}` });
        }
      }
    }
    const done = await Promise.allSettled(searches.map((s) => (s.key ? cached(s.key, s.run) : s.run())));
    done.forEach((r, i) => {
      if (r.status === "fulfilled") add(r.value, searches[i].weight);
      else log(`search ${searches[i].name} failed: ${r.reason?.message}`);
    });
    if (!pool.size && done.length && done.every((r) => r.status === "rejected")) throw new FindError("blocked", "Every search source refused or failed.");
    // Search engines often list only the current manual; the asked version sits beside it.
    const version = req.searchUrl ? undefined : versionsOf(req.query, q.terms).values().next().value;
    if (version) {
      for (const c of [...pool.values()].filter((c) => authorityScore(c.url, q.names) >= 0.85).slice(0, 3)) {
        const url = docsForVersion(c.url, version);
        if (url && !pool.has(url)) pool.set(url, { ...c, url, title: "", snippet: "", date: null });
      }
    }
    return [...pool.values()].sort((a, b) => b.prior - a.prior);
  }

  async function enrich(c, req, q, signal) {
    let html = "";
    let status = 0;
    try {
      const cookie = req.searchUrl && req.cookie && new URL(c.url).origin === new URL(req.searchUrl).origin ? req.cookie : "";
      const read = () => readPage(c.url, { signal, cookie, timeoutMs: 5000 });
      const r = await (cookie ? read() : cached(`page ${c.url}`, read));
      status = r.status;
      if (status < 400) html = r.body ?? "";
    } catch (error) {
      log(`read ${c.url} failed: ${error.message}`);
    }
    const pageTitle = htmlToText(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]);
    const text = html ? htmlToText(html.replace(/<(nav|footer|aside)\b[\s\S]*?<\/\1\s*>/gi, " ")).slice(0, 200_000) : c.snippet;
    const title = clip(pageTitle || c.title || c.url, 200);
    const words = tokens(text);
    const page = {
      ...c, title, text, html, read: Boolean(html), gone: status === 404 || status === 410,
      // Both are "last changed" claims, so the later one stands.
      date: [html && pageDate({ html, url: c.url }, now()), c.date].filter(Boolean).sort().at(-1) ?? null,
      titleTokens: new Set(tokens(`${title} ${c.title}`)), urlTokens: new Set(tokens(decodeURI2(c.url))), bodyCounts: counts(words), bodyLength: words.length,
    };
    page.datesListed = q.terms.includes("date") ? countDates(text) : 0;
    page.isRecord = q.record !== null && isRecord(q.record, page);
    // A record is often titled by a code ("tgt-20200201"), so its opening text acts as its title.
    page.opening = page.isRecord ? new Set(tokens(text.slice(0, 20_000))) : null;
    page.spam = spamScore({ ...page, record: Boolean(q.record) });
    // "We compared 2019 with 2018" in a filing is not a product test.
    page.firstHand = page.isRecord ? 0 : firstHandScore(page);
    page.authority = c.official ? 1 : authorityScore(c.url, q.names);
    page.outdated = saysOutdated(text);
    page.versions = versionsOf(`${title} . ${c.title} . ${decodeURI2(c.url).replace(/[/_]/g, " ")}`, q.terms);
    for (const [name, v] of hostVersions(c.url, q.terms)) page.versions.set(name, v);
    return page;
  }

  function rank(pages, req, q, profile) {
    const idf = new Map(q.terms.map((t) => [t, Math.log(1 + pages.length / (0.5 + pages.filter((p) => p.bodyCounts.has(t) || p.titleTokens.has(t)).length)) + 0.2]));
    if (profile) for (const t of q.terms) if (profile.foreign.has(t)) idf.set(t, idf.get(t) * 0.2);
    for (const t of q.terms) if (TIME_WORDS.has(t)) idf.set(t, idf.get(t) * 0.2);
    // How much of the subject the title or address names, against the best page found.
    const named = pages.map((p) => q.subject.filter((t) => p.titleTokens.has(t) || p.urlTokens.has(t) || p.opening?.has(t)).length / q.subject.length);
    const mostNamed = Math.max(...named);
    const copyOf = findCopies(pages);
    const maxPrior = Math.max(...pages.map((p) => p.prior));
    const asked = versionsOf(req.query, q.terms);
    const newest = new Map();
    // A planned version replaces nothing yet, and a newer short-lived one does not replace an LTS.
    const sets = pages.filter((p) => !isPlanned(p.title) && (!q.lts || /\blts\b/i.test(p.title)));
    for (const p of sets) for (const [name, v] of p.versions) if (!newest.has(name) || compareVersions(v, newest.get(name)) > 0) newest.set(name, v);
    const comparesVersions = q.howTo || q.wantsNew || req.maxAge !== null;

    for (const [i, p] of pages.entries()) {
      const notes = [];
      let trust = 0.35 + 0.4 * p.authority + 0.25 * p.firstHand - 0.45 * p.spam;
      p.relevance = relevance(p, q, idf);
      let score = 1.6 * p.relevance + 0.6 * (p.prior / maxPrior) + (q.wantsNew || q.record ? 0.9 : 0.45) * p.authority;
      // A record has a name to match in full. Elsewhere good titles vary, so only a miss counts.
      const unnamed = q.record ? mostNamed - named[i] : mostNamed > 0 && named[i] === 0 ? 1 : 0;
      score -= 0.8 * unnamed;
      if (unnamed >= 0.5) notes.push("title does not name the subject");
      if (q.record) {
        if (/\bdraft\b/i.test(`${p.title} ${p.url}`) && !q.terms.includes("draft")) {
          score -= 0.6;
          notes.push("a draft, not the final document");
        }
        if (p.isRecord) {
          score += 0.7;
          trust += 0.2;
          notes.push("the document itself");
        } else if (!p.read && p.authority === 1 && /\.pdf$/i.test(new URL(p.url).pathname) && named[i] === mostNamed) {
          score += 0.5;
          notes.push("official PDF, not read");
        }
      }
      if (profile) {
        const fit = roleScore(profile, p);
        score += 1.1 * fit;
        if (fit > 0.3) notes.push(`fits the role: ${clip(profile.role, 60)}`);
      }
      // The query names this document by its number.
      if (p.named) score += 0.5;
      if (p.authority >= 0.85) notes.push("official or first-party source");
      score += (q.advice ? 0.9 : 0.25) * p.firstHand;
      if (p.firstHand >= 0.5) notes.push("reports its own test with numbers");
      score -= (q.advice ? 1.2 : 0.7) * p.spam;
      if (p.spam >= 0.4) notes.push("demoted: affiliate or list-style page");
      if (copyOf[i] !== null && !p.isRecord) {
        score -= 0.6;
        trust -= 0.2;
        notes.push("demoted: repeats another result's text");
      }

      if (foreignScript(req.query, p.text)) {
        score -= 0.8;
        notes.push("in another language than the query");
      }

      const wrongVersion = [...asked].some(([name, v]) => p.versions.has(name) && p.versions.get(name).split(".")[0] !== v.split(".")[0]);
      const oldVersion = !asked.size && comparesVersions && [...p.versions].find(([name, v]) => newest.has(name) && +v.split(".")[0] < +newest.get(name).split(".")[0]);
      if (wrongVersion || oldVersion) {
        score -= 0.7;
        trust -= 0.15;
        notes.push(wrongVersion ? "covers a different version" : `outdated: covers version ${oldVersion[1]}, newer is ${newest.get(oldVersion[0])}`);
      }
      if (p.outdated) {
        score -= q.years.size ? 0.15 : 0.6;
        trust -= 0.15;
        notes.push("page says it is outdated or replaced");
      }
      const age = ageDays(p.date, now());
      if (q.wantsNew || req.maxAge !== null) score += age === null ? (req.maxAge === null ? 0.25 : 0) : 0.5 * 2 ** (-age / 365);
      if (q.years.size) {
        const stated = p.isRecord ? fiscalYears(p.text) : new Set();
        const years = stated.size ? stated : yearsIn(`${p.title} ${decodeURI2(p.url)}`);
        // A fiscal year may end, and is always reported, in the next calendar year.
        const near = q.fiscal && [...q.years].some((y) => years.has(y + 1));
        if ([...q.years].some((y) => years.has(y))) score += 0.35;
        else if (years.size && !near) {
          score -= q.record ? 1.4 : 0.5;
          notes.push(`covers ${[...years].sort().at(-1)}, not ${[...q.years].join(" or ")}`);
        }
      }
      if (!p.read) trust -= 0.1;

      // Freshness is a request, so in-range pages come first; the rest stay visible and marked.
      p.tier = req.maxAge === null ? 0 : age === null ? 1 : age <= req.maxAge ? 0 : 2;
      if (p.tier === 2) notes.push(`older than ${req.maxAge} days`);
      if (p.tier === 1) notes.push("no date found");
      const hits = q.terms.filter((t) => p.bodyCounts.has(t) || p.titleTokens.has(t)).length;
      p.why = clip(`Matches ${hits} of ${q.terms.length} query terms${notes.length ? "; " + notes.join("; ") : ""}.`, 300);
      p.trust = Math.round(Math.min(1, Math.max(0, trust)) * 100) / 100;
      p.score = score;
      p.hits = hits;
    }
    // Long pages mention everything once; drop the ones far less relevant than the best.
    const floor = 0.4 * Math.max(...pages.map((p) => p.relevance));
    return pages.filter((p) => !p.gone && p.hits > 0 && (req.searchUrl || !p.read || p.relevance >= floor)).sort((a, b) => a.tier - b.tier || b.score - a.score);
  }

  return async function find(body) {
    const req = validate(body);
    const q = describe(req.topic);
    const profile = roleProfile(req.role);
    const total = AbortSignal.timeout(TOTAL_MS);
    const pool = await gather(req, q, profile, AbortSignal.any([total, AbortSignal.timeout(SEARCH_MS)]));
    if (!pool.length) return { results: [] };
    const pages = await Promise.all(pool.slice(0, req.searchUrl ? 30 : READ_PAGES).map((c) => enrich(c, req, q, total)));
    const ranked = rank(pages, req, q, profile);
    // On the open web, one site should not fill the list.
    const perHost = new Map();
    // /security, /security/ and /security/index.md are one page; keep the readable address.
    const same = (url) => url.replace(/(?:\/index)?\.(?:md|html?)$|\/$/, "");
    const readable = new Set(ranked.filter((p) => !p.url.endsWith(".md")).map((p) => same(p.url)));
    const shown = new Set();
    const picked = ranked.filter((p) => {
      const key = same(p.url);
      if (shown.has(key) || (p.url.endsWith(".md") && readable.has(key))) return false;
      shown.add(key);
      const host = new URL(p.url).hostname;
      perHost.set(host, (perHost.get(host) ?? 0) + 1);
      return req.searchUrl || perHost.get(host) <= 4;
    });
    return { results: picked.slice(0, 10).map(({ url, title, date, trust, why }) => ({ url, title, date: date ?? null, trust, why })) };
  };
}

function decodeURI2(url) {
  try { return decodeURIComponent(url); } catch { return url; }
}
