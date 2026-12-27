// Where candidates come from. Each provider returns [{ url, title, snippet, date }]
// in its own order. Keys come from the environment, never from the repo.
import { attrs, canonicalUrl, htmlToText, namesIn, squash, terms } from "./text.mjs";
import { parseDate, yearsIn } from "./dates.mjs";
import { fetchText } from "./net.mjs";

const env = process.env;

async function getJson(url, options) {
  const r = await fetchText(url, options);
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.body);
}

async function brave(query, { signal }) {
  const u = `https://api.search.brave.com/res/v1/web/search?count=20&q=${encodeURIComponent(query.slice(0, 390))}`;
  const data = await getJson(u, { signal, headers: { "X-Subscription-Token": env.BRAVE_API_KEY, Accept: "application/json" } });
  return (data.web?.results ?? []).map((r) => ({ url: r.url, title: htmlToText(r.title), snippet: htmlToText(r.description), date: parseDate(r.page_age) }));
}

async function tavily(query, { signal }) {
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.TAVILY_API_KEY}` },
    body: JSON.stringify({ query: query.slice(0, 390), max_results: 15 }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return ((await response.json()).results ?? []).map((r) => ({ url: r.url, title: squash(r.title), snippet: squash(r.content), date: parseDate(r.published_date) }));
}

let ddgPausedUntil = 0;
async function duckduckgo(query, { signal }) {
  if (Date.now() < ddgPausedUntil) throw new Error("paused after a bot check");
  const r = await fetchText(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, { signal });
  if (r.status !== 200) {
    // A bot check is a refusal. Stop asking for a while instead of working around it.
    ddgPausedUntil = Date.now() + 10 * 60_000;
    throw new Error(`refused (HTTP ${r.status})`);
  }
  const out = [];
  for (const block of r.body.split(/class="[^"]*result__body/).slice(1)) {
    const link = block.match(/<a\b[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/);
    if (!link || /result--ad|duckduckgo\.com\/y\.js/.test(block)) continue;
    const href = new URL(attrs(link[0].slice(0, link[0].indexOf(">") + 1)).href, "https://duckduckgo.com");
    out.push({ url: href.searchParams.get("uddg") ?? href.href, title: htmlToText(link[1]), snippet: htmlToText(block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/)?.[1]), date: null });
  }
  return out;
}

async function wikipedia(query, { signal }) {
  // Every word must match, so a long question finds nothing: relax it step by step.
  const names = namesIn(query);
  const attempts = [terms(query).slice(0, 9).join(" "), names.slice(0, 6).join(" "), [...new Set([...names, ...terms(query)])].slice(0, 9).join(" OR ")];
  const found = new Map();
  for (const words of [...new Set(attempts)].filter(Boolean)) {
    const data = await getJson(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=8&srprop=snippet|timestamp&srsearch=${encodeURIComponent(words)}`, { signal });
    for (const r of data.query?.search ?? []) if (!found.has(r.title)) found.set(r.title, r);
    if (found.size >= 5) break;
  }
  return [...found.values()].slice(0, 12).map((r) => ({
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replaceAll(" ", "_")).replace(/%2C/g, ",").replace(/%3A/g, ":")}`,
    title: r.title, snippet: htmlToText(r.snippet), date: parseDate(r.timestamp),
  }));
}

async function hackerNews(query, { signal }) {
  const data = await getJson(`https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=8&query=${encodeURIComponent(terms(query).slice(0, 6).join(" "))}`, { signal });
  return (data.hits ?? []).filter((h) => h.url).map((h) => ({ url: h.url, title: squash(h.title), snippet: "", date: null }));
}

/** Specifications named by number have one canonical address. */
async function standards(query) {
  const out = [];
  for (const m of query.matchAll(/\bRFC[\s-]?(\d{1,5})\b/gi)) out.push({ url: `https://www.rfc-editor.org/rfc/rfc${+m[1]}.html`, title: `RFC ${+m[1]}`, snippet: "", date: null, official: true, named: true });
  for (const m of query.matchAll(/\bPEP[\s-]?(\d{1,4})\b/gi)) out.push({ url: `https://peps.python.org/pep-${m[1].padStart(4, "0")}/`, title: `PEP ${+m[1]}`, snippet: "", date: null, official: true, named: true });
  if (/\biana\b/i.test(query)) {
    for (const [ask, path, title] of IANA) if (ask.test(query)) out.push({ url: `https://www.iana.org/assignments/${path}`, title, snippet: "", date: null, official: true, named: true });
  }
  return out;
}

const IANA = [
  [/status code/i, "http-status-codes/http-status-codes.xhtml", "IANA HTTP Status Code Registry"],
  [/character set|charset/i, "character-sets/character-sets.xhtml", "IANA Character Sets Registry"],
];

/** "BEST BUY CO INC  (BBY)  (CIK 0000764478)": does the query name this company, or its ticker? */
export function filerNamed(display, query) {
  const asked = terms(query);
  const [name, ticker = ""] = String(display ?? "").split("(");
  const first = terms(name).filter((t) => !/^(?:inc|corp|co|ltd|llc|plc|company|corporation|group|holding)$/.test(t)).slice(0, 2);
  return (first.length > 0 && first.every((t) => asked.includes(t))) || terms(ticker).some((t) => t !== "cik" && asked.includes(t));
}

/** Company filings, straight from the regulator's own full-text search. */
async function secFilings(query, { signal }) {
  if (!/\b(?:10-?k|annual report|balance sheet|(?:total|current) assets|goodwill|deferred tax)\b/i.test(query)) return [];
  const names = namesIn(query).filter((w) => !/^(?:\d+|10-K|FY\d*|Co|Corp|Corporation|Company|Inc)$/i.test(w));
  // The filing search needs every word, so the company's name alone is the fallback.
  for (const words of [terms(query).slice(0, 12).join(" ").replace(/\b10k\b/, "10-K"), names.slice(0, 3).join(" "), names[0]]) {
    const found = words ? await filings(words, query, signal) : [];
    if (found.length) return found;
  }
  return [];
}

async function filings(words, query, signal) {
  const params = new URLSearchParams({ q: words, forms: "10-K" });
  const year = Math.min(...yearsIn(query));
  if (Number.isFinite(year)) {
    params.set("dateRange", "custom");
    params.set("startdt", `${year}-01-01`);
    params.set("enddt", `${year + 1}-12-31`);
  }
  const data = await getJson(`https://efts.sec.gov/LATEST/search-index?${params}`, { signal });
  return (data.hits?.hits ?? []).filter((h) => filerNamed(h._source?.display_names?.[0], query)).slice(0, 6).flatMap(({ _id, _source: s }) => {
    const file = String(_id).split(":")[1];
    if (!file || !s?.ciks?.[0] || !s.adsh) return [];
    return [{
      url: `https://www.sec.gov/Archives/edgar/data/${+s.ciks[0]}/${s.adsh.replaceAll("-", "")}/${file}`,
      title: `${s.display_names?.[0] ?? "Company"} Form ${s.form ?? "10-K"} ${s.period_ending ?? ""}`, snippet: "", date: parseDate(s.file_date),
    }];
  });
}

/** Research papers, only when the query is about research. */
async function openAlex(query, { signal }) {
  if (!/\b(?:conference|proceedings|journal|papers?|study|studies|research)\b/i.test(query)) return [];
  const data = await getJson(`https://api.openalex.org/works?per-page=4&search=${encodeURIComponent(terms(query).slice(0, 12).join(" "))}`, { signal });
  return (data.results ?? []).flatMap((w) => {
    const url = w.primary_location?.landing_page_url ?? w.doi;
    return url ? [{ url, title: squash(w.title), snippet: "", date: parseDate(w.publication_date) }] : [];
  });
}

/** Open-web providers usable right now, best first. */
export function webProviders() {
  const list = [{ name: "standards", weight: 1.5, search: standards, once: true }, { name: "sec", weight: 1, search: secFilings, once: true }];
  if (env.BRAVE_API_KEY) list.push({ name: "brave", weight: 1.2, search: brave });
  if (env.TAVILY_API_KEY) list.push({ name: "tavily", weight: 1.1, search: tavily });
  if (!env.BRAVE_API_KEY && !env.TAVILY_API_KEY) list.push({ name: "duckduckgo", weight: 1, search: duckduckgo });
  list.push({ name: "wikipedia", weight: 0.7, search: wikipedia, once: true });
  list.push({ name: "openalex", weight: 0.4, search: openAlex, once: true });
  if (!env.BRAVE_API_KEY && !env.TAVILY_API_KEY) list.push({ name: "hackernews", weight: 0.35, search: hackerNews });
  return list;
}

/** Put the query into a site-search URL, whatever style of URL we were given. */
export function siteSearchUrl(searchUrl, query) {
  const q = encodeURIComponent(query);
  if (/\{[\w ]*\}|%s/.test(searchUrl)) return searchUrl.replace(/\{[\w ]*\}|%s/, q);
  const u = new URL(searchUrl);
  const key = ["q", "query", "s", "search", "term", "keyword", "keywords"].find((k) => u.searchParams.has(k)) ?? "q";
  u.searchParams.set(key, query);
  return u.href;
}

function fromJson(data, base) {
  const out = [];
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 6) return;
    if (Array.isArray(node)) return node.forEach((x) => walk(x, depth + 1));
    const link = node.url ?? node.link ?? node.href ?? node.permalink;
    const title = node.title ?? node.name ?? node.headline;
    if (typeof link === "string" && typeof title === "string") {
      out.push({ url: new URL(link, base).href, title: htmlToText(title), snippet: htmlToText(node.snippet ?? node.description ?? node.excerpt ?? node.summary ?? ""), date: parseDate(node.date ?? node.published ?? node.updated ?? node.published_at) });
      return;
    }
    Object.values(node).forEach((x) => walk(x, depth + 1));
  };
  walk(data, 0);
  const next = typeof data?.next === "string" ? new URL(data.next, base).href : null;
  return { items: out, next };
}

function fromHtml(html, base) {
  const main = html.match(/<main\b[\s\S]*<\/main>/i)?.[0] ??
    html.replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const here = new URL(base);
  const links = [...main.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)];
  const items = [];
  let next = null;
  links.forEach((m, i) => {
    const a = attrs(m[0].slice(0, m[0].indexOf(">") + 1));
    const title = htmlToText(m[1]);
    if (!a.href || /^(#|mailto:|javascript:)/i.test(a.href)) return;
    let u;
    try { u = new URL(a.href, base); } catch { return; }
    if (/\bnext\b/i.test(a.rel ?? "") || /^(next|older|more results)\b/i.test(title)) { next ??= u.href; return; }
    if (!title || /^\d+$|^(prev|previous|first|last|home)\b/i.test(title) || (u.origin === here.origin && u.pathname === here.pathname)) return;
    const after = main.slice(m.index + m[0].length, links[i + 1]?.index ?? m.index + m[0].length + 600);
    items.push({ url: u.href, title, snippet: htmlToText(after).slice(0, 400), date: parseDate(htmlToText(after)) });
  });
  next ??= html.match(/<link\b[^>]*rel=["']?next["']?[^>]*>/i)?.[0] ? new URL(attrs(html.match(/<link\b[^>]*rel=["']?next["']?[^>]*>/i)[0]).href, base).href : null;
  return { items, next };
}

/** A site's own search, following a few result pages: the useful post may be on page 4. */
export async function siteSearch(searchUrl, query, { signal, cookie, allowPrivate, maxPages = 5 }) {
  const words = terms(query);
  // Simple site searches require every word, so relax the query when it finds nothing.
  const attempts = [...new Set([query, words.join(" "), words.slice(0, 3).join(" "), [...words].sort((a, b) => b.length - a.length)[0] ?? query])];
  let lastError = null;
  for (const attempt of attempts) {
    const found = new Map();
    let url = siteSearchUrl(searchUrl, attempt);
    const origin = new URL(url).origin;
    const seen = new Set();
    for (let page = 0; url && page < maxPages && !seen.has(url) && !signal.aborted; page++) {
      seen.add(url);
      let parsed;
      try {
        const r = await fetchText(url, { signal, cookie, allowPrivate, timeoutMs: 6000 });
        if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
        parsed = /json/i.test(r.type) || /^\s*[[{]/.test(r.body) ? fromJson(JSON.parse(r.body), r.url) : fromHtml(r.body, r.url);
      } catch (error) {
        lastError = error;
        break;
      }
      for (const item of parsed.items) {
        const key = canonicalUrl(item.url);
        if (key && !found.has(key)) found.set(key, { ...item, url: key });
      }
      url = parsed.next && new URL(parsed.next).origin === origin ? parsed.next : null;
    }
    if (found.size) return [...found.values()];
  }
  if (lastError) throw lastError;
  return [];
}
