// Page dates and product versions (blocker 5: old pages win).
import { attrs, htmlToText, stem } from "./text.mjs";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY = 86_400_000;

function ymd(y, m, d, now) {
  const t = Date.UTC(y, m - 1, d);
  const date = new Date(t);
  // Reject 31 Feb and dates in the future: a planned date is not a publish date.
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || y < 1990 || t > now + DAY) return null;
  return date.toISOString().slice(0, 10);
}

/** First recognisable full date in a string, as YYYY-MM-DD, or null. */
export function parseDate(s, now = Date.now()) {
  const text = String(s ?? "");
  let m = text.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/);
  if (m) return ymd(+m[1], +m[2], +m[3], now);
  m = text.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) return ymd(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2], now);
  m = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/);
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) return ymd(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1], now);
  return null;
}

/** How many different full dates a text states. */
export function countDates(text) {
  const month = "(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\\.?";
  const re = new RegExp(`\\b(?:(?:19|20)\\d\\d-\\d\\d-\\d\\d|${month} \\d{1,2},? (?:19|20)\\d\\d|\\d{1,2} ${month},? (?:19|20)\\d\\d)\\b`, "gi");
  return new Set(String(text ?? "").toLowerCase().match(re)).size;
}

/** Best date for a page: its stated modified date, then published, then visible text, then URL. */
export function pageDate({ html = "", url = "" }, now = Date.now()) {
  const modified = [];
  const published = [];
  for (const m of html.matchAll(/"(dateModified|datePublished)"\s*:\s*"([^"]+)"/g)) {
    (m[1] === "dateModified" ? modified : published).push(m[2]);
  }
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property ?? a.name ?? a.itemprop ?? "").toLowerCase();
    if (/^(article:modified_time|og:updated_time|last-modified|datemodified|dcterms\.modified|revised)$/.test(key)) modified.push(a.content);
    if (/^(article:published_time|datepublished|date|pubdate|dc\.date|dcterms\.(date|created|issued)|citation_publication_date)$/.test(key)) published.push(a.content);
  }
  const text = htmlToText(html);
  const label = (re) => text.match(re)?.[1];
  modified.push(label(/\b(?:last\s+)?(?:updated|modified|revised|reviewed)(?:\s+(?:on|at))?\s*:?\s*(.{8,30})/i));
  published.push(label(/\b(?:published|posted|issued|date)(?:\s+on)?\s*:?\s*(.{8,30})/i));
  for (const m of html.matchAll(/<time\b[^>]*datetime\s*=\s*["']?([^"'>\s]+)/gi)) { published.push(m[1]); break; }
  published.push(url.match(/\/(\d{4}\/\d{1,2}\/\d{1,2})(?:\/|$)/)?.[1]);
  for (const list of [modified, published]) {
    for (const s of list) {
      const d = s && parseDate(s, now);
      if (d) return d;
    }
  }
  return null;
}

export const ageDays = (date, now = Date.now()) => (date ? Math.max(0, (now - Date.parse(date)) / DAY) : null);

/** Does the page itself say that something newer replaced it? */
export function saysOutdated(text) {
  const head = String(text ?? "").slice(0, 2500);
  return /\b(?:this|the)\s+(?:page|document|article|guide|version|notice|policy|post|release|documentation)\s+(?:is|has been|was|are)\s+(?:now\s+)?(?:outdated|out of date|obsolete|superseded|replaced|deprecated|archived|withdrawn|no longer (?:maintained|supported|current|in force))/i.test(head) ||
    /\b(?:superseded by|you are (?:viewing|reading) (?:an? )?(?:old|older|outdated|archived)|documentation for an? (?:old|older|unsupported) version)\b/i.test(head);
}

/** Years a query or a page heading names: "2019", "FY2019", "FY19", "20190202". */
export function yearsIn(s) {
  const text = String(s ?? "");
  const out = new Set();
  for (const m of text.matchAll(/(?<!\d)((?:19|20)\d\d)(?:(?!\d)|(?=[01]\d[0-3]\d(?!\d)))/g)) out.add(+m[1]);
  for (const m of text.matchAll(/\bfy\s?'?(\d\d)(?!\d)/gi)) out.add(2000 + +m[1]);
  return out;
}

/**
 * Fiscal years a filing's cover can stand for. A year that ends in January or
 * February is named after either calendar year, depending on the company.
 */
export function fiscalYears(text) {
  const end = String(text ?? "").slice(0, 20_000).match(/fiscal year ended:?\s*([a-z]+)\.? \d{1,2}, ?(\d{4})/i);
  if (!end) return new Set();
  return new Set(/^(?:jan|feb)/i.test(end[1]) ? [+end[2], +end[2] - 1] : [+end[2]]);
}

/** Is this page about something planned rather than released? */
export const isPlanned = (title) => /\b(?:roadmap|upcoming|planned|alpha|beta|preview|release candidate|rc\d*)\b/i.test(title);

/** Version numbers written after a query word: "Tailwind 4", "tailwind v3.4", "PostgreSQL: Documentation: 18". */
export function versionsOf(text, queryTerms) {
  const out = new Map();
  for (const m of String(text ?? "").toLowerCase().matchAll(/([\p{L}][\p{L}.+#]*)(?:[\s:|/-]+(?:documentation|docs|manual|reference)\b)?[\s:|/-]+(?:version\s+|v)?(\d{1,2}(?:\.\d{1,3}){0,2})(?![\d%.]*\d|\s*(?:%|steps?|ways|tips|best|days|weeks|months|years|minutes|hours))/gu)) {
    const word = stem(m[1]);
    if (!queryTerms.includes(word)) continue;
    const old = out.get(word);
    if (!old || compareVersions(m[2], old) > 0) out.set(word, m[2]);
  }
  return out;
}

/** Version in a docs host such as v2.tailwindcss.com, for each query word in the site's name. */
export function hostVersions(url, queryTerms) {
  const m = new URL(url).hostname.match(/^v(\d{1,2})\.(?:docs\.)?([^.]+)\./);
  return new Map(m ? queryTerms.filter((t) => t.length > 2 && m[2].includes(t)).map((t) => [t, m[1]]) : []);
}

/** The same docs page for another version: /docs/current/x -> /docs/18/x. Null when the address has no version. */
export function docsForVersion(url, version) {
  const u = new URL(url);
  const path = u.pathname.replace(/\/(?:current|latest|stable|v?\d{1,2}(?:\.\d{1,2})?)(?=\/)/, (s) => (/^\/v\d/.test(s) ? "/v" : "/") + version);
  if (path === u.pathname) return null;
  u.pathname = path;
  return u.href;
}

export function compareVersions(a, b) {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
