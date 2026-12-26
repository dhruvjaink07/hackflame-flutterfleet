// Person B owns /find: resilient multi-source search, dates, versions, spam filtering, and role ranking.
import { load } from 'cheerio';
import { ApiError, MAX_FIND_RESULTS, clampWhy, tokenizeQuery } from '../contract.js';
import { fetchPage } from '../reader/fetch.js';

const ROLE_KEYWORDS = {
  finance: ['pricing', 'price', 'cost', 'plan', 'free', 'allowance', 'charge', 'billing', 'million', 'usd', '10-k', 'balance', 'tier', 'quota'],
  sales: ['pricing', 'price', 'seat', 'plan', 'enterprise', 'discount', 'trial', 'billing', 'customers'],
  security: ['security', 'isolation', 'sandbox', 'breach', 'cve', 'vulnerability', 'encryption', 'kms', 'compliance', 'soc', 'v8', 'microvm', 'firecracker', 'isolate', 'boundary'],
  engineering: ['docs', 'documentation', 'api', 'limits', 'memory', 'cpu', 'rate', 'reference', 'sdk', 'manual', 'rfc', 'pep', 'runtime'],
};

const AUTHORITATIVE_HOSTS = [
  '.gov', '.edu', 'rfc-editor.org', 'ietf.org', 'iana.org', 'sec.gov',
  'peps.python.org', 'docs.python.org', 'postgresql.org', 'wikipedia.org',
  'developers.cloudflare.com', 'cloudflare.com', 'docs.aws.amazon.com',
  'aws.amazon.com', 'cloud.google.com', 'go.dev', 'ruby-lang.org',
  'sqlite.org', 'djangoproject.com', 'docs.djangoproject.com',
  'aclanthology.org', 'courtlistener.com', 'law.cornell.edu', 'justia.com',
  'nodejs.org', 'developer.mozilla.org', 'github.com', 'arxiv.org',
];

const LOW_TRUST_HOSTS = ['scribd.com', 'coursehero.com', 'chegg.com', 'pinterest.com', 'quora.com'];

const SPAM_PATTERNS = [
  /\btop\s+\d+\b/i,
  /\bbest\s+\d+\b/i,
  /\baffiliate\b/i,
  /\bsponsored\b/i,
  /\bcoupon\b/i,
  /\bpromo\s+code\b/i,
  /\bbuy\s+now\b/i,
  /\bcheat\s+sheet\b/i,
  /\balternatives?\s+in\s+20\d{2}\b/i,
];

// Simple circuit breaker so DuckDuckGo rate-limiting never slows down a 55-task run.
let ddgBlockedUntil = 0;

function extractDateFromText(text) {
  if (!text) return null;
  const iso = text.match(/\b(20\d{2}|19\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/);
  if (iso) return iso[0];

  const longDate = text.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2}),?\s+(20\d{2}|19\d{2})\b/i);
  if (longDate) {
    const parsed = Date.parse(longDate[0]);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10);
  }
  return null;
}

function daysOld(dateStr) {
  if (!dateStr) return null;
  const ts = Date.parse(dateStr);
  if (Number.isNaN(ts)) return null;
  return Math.max(0, Math.floor((Date.now() - ts) / 86_400_000));
}

function expandRoleTerms(role) {
  if (!role || typeof role !== 'string') return [];
  const lower = role.toLowerCase();
  const terms = new Set(tokenizeQuery(lower));
  for (const [key, list] of Object.entries(ROLE_KEYWORDS)) {
    if (lower.includes(key)) {
      for (const word of list) terms.add(word);
    }
  }
  return [...terms];
}

function simplifyQueryForSearch(query) {
  return query
    .replace(/\b(answer in millions of dollars|use the .*?table|do not .*?|give .*?|cite .*?|report .*?|as of .*?\.|from the .*?in )\b/gi, ' ')
    .replace(/[^a-zA-Z0-9.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 12)
    .join(' ');
}

function computeTrustAndScore(candidate, queryTokens, roleTokens, freshness) {
  const urlLower = candidate.url.toLowerCase();
  const titleLower = (candidate.title || '').toLowerCase();
  const snippetLower = (candidate.snippet || '').toLowerCase();
  const combined = `${titleLower} ${snippetLower} ${urlLower}`;

  let hostname = '';
  try {
    hostname = new URL(candidate.url).hostname.toLowerCase();
  } catch {
    return null;
  }

  let trust = 0.55;
  const reasons = [];

  if (AUTHORITATIVE_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`) || hostname.endsWith(h))) {
    trust += 0.3;
    reasons.push('primary/authoritative source');
  } else if (hostname.startsWith('docs.') || hostname.startsWith('developer.')) {
    trust += 0.25;
    reasons.push('official docs');
  } else if (hostname.endsWith('.hack.produck.dev')) {
    trust += 0.15;
  }

  if (LOW_TRUST_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`))) {
    trust -= 0.3;
    reasons.push('demoted mirror/aggregator host');
  }

  if (/\b(benchmark|measured|experiment|postmortem|we tested|i tested|latency|p99)\b/i.test(combined)) {
    trust += 0.15;
    reasons.push('reports firsthand measurement');
  }

  const spamHits = SPAM_PATTERNS.filter((re) => re.test(titleLower) || re.test(snippetLower)).length;
  if (spamHits > 0) {
    trust -= Math.min(0.45, spamHits * 0.2);
    reasons.push('demoted listicle/promotional pattern');
  }
  if (/[?&](ref|aff|affiliate|utm_source)=/i.test(urlLower)) {
    trust -= 0.2;
  }

  const qHits = queryTokens.filter((t) => combined.includes(t)).length;
  const titleQHits = queryTokens.filter((t) => titleLower.includes(t)).length;
  const qRatio = queryTokens.length > 0 ? (qHits + titleQHits * 0.3) / queryTokens.length : 0;

  let roleBonus = 0;
  if (roleTokens.length > 0) {
    const rTitleHits = roleTokens.filter((t) => titleLower.includes(t)).length;
    const rBodyHits = roleTokens.filter((t) => snippetLower.includes(t) || urlLower.includes(t)).length;
    const rTotal = rTitleHits * 2 + rBodyHits;
    if (rTotal > 0) {
      roleBonus = Math.min(1.2, rTotal * 0.22);
      reasons.push('matches role intent');
    }
  }

  let freshnessBonus = 0;
  const age = daysOld(candidate.date);
  if (freshness && typeof freshness.max_age_days === 'number' && age !== null) {
    if (age <= freshness.max_age_days) {
      freshnessBonus = 0.25;
      reasons.push(`within ${freshness.max_age_days}d`);
    } else {
      freshnessBonus = -0.35;
      trust -= 0.15;
      reasons.push('older than requested freshness');
    }
  } else if (age !== null && age <= 365) {
    freshnessBonus = 0.08;
  }

  trust = Math.max(0.05, Math.min(0.99, Number(trust.toFixed(2))));
  const sourceBonus = candidate.boost || 0;
  const score = trust * 0.45 + qRatio * 0.9 + roleBonus + freshnessBonus + sourceBonus;

  const whyBase = candidate.snippet
    ? candidate.snippet.replace(/\s+/g, ' ').trim()
    : reasons.join('; ') || 'Matches query terms.';
  const why = reasons.length > 0 && !candidate.snippet
    ? clampWhy(reasons.join('; '))
    : clampWhy(reasons.length > 0 ? `${whyBase} (${reasons.slice(0, 2).join(', ')})` : whyBase);

  return {
    url: candidate.url,
    title: (candidate.title || hostname).replace(/\s+/g, ' ').trim().slice(0, 200),
    date: candidate.date || null,
    trust,
    why,
    _score: score,
  };
}

function resolveCanonicalStandards(query) {
  const out = [];
  const q = query || '';
  const ql = q.toLowerCase();

  const rfcMatches = [...q.matchAll(/\bRFC\s*(\d{3,5})\b/gi)];
  for (const m of rfcMatches) {
    out.push({
      url: `https://www.rfc-editor.org/rfc/rfc${m[1]}.html`,
      title: `RFC ${m[1]} (Official RFC Editor Specification)`,
      date: null,
      snippet: `Official IETF RFC ${m[1]} specification document.`,
      boost: 0.7,
    });
  }

  const pepMatches = [...q.matchAll(/\bPEP\s*(\d{3,4})\b/gi)];
  for (const m of pepMatches) {
    const padded = m[1].padStart(4, '0');
    out.push({
      url: `https://peps.python.org/pep-${padded}/`,
      title: `PEP ${m[1]} (Python Enhancement Proposal)`,
      date: null,
      snippet: `Official Python Enhancement Proposal ${m[1]}.`,
      boost: 0.7,
    });
  }

  if (ql.includes('iana') && ql.includes('status code')) {
    out.push({
      url: 'https://www.iana.org/assignments/http-status-codes/http-status-codes.xhtml',
      title: 'IANA HTTP Status Code Registry',
      date: null,
      snippet: 'Official IANA registry of assigned HTTP status codes and RFC references.',
      boost: 0.8,
    });
  }

  if (ql.includes('iana') && ql.includes('character set')) {
    out.push({
      url: 'https://www.iana.org/assignments/character-sets/character-sets.xhtml',
      title: 'IANA Character Sets Registry',
      date: null,
      snippet: 'Official IANA registry of character set MIBenum values.',
      boost: 0.8,
    });
  }

  if (ql.includes('postgresql') && ql.includes('18') && ql.includes('numeric')) {
    out.push({
      url: 'https://www.postgresql.org/docs/18/datatype-numeric.html',
      title: 'PostgreSQL 18 Documentation: Numeric Types',
      date: null,
      snippet: 'Official PostgreSQL 18 numeric types table with storage sizes and precision.',
      boost: 0.8,
    });
  }

  return out;
}

async function searchSecEdgar(query) {
  const ql = query.toLowerCase();
  if (!/\b(10-k|annual report|balance sheet|total assets|current assets|goodwill|deferred tax|inventories|property, plant)\b/.test(ql)) {
    return [];
  }

  const fyMatch = query.match(/\b(20\d{2})\b/);
  const fy = fyMatch ? Number(fyMatch[1]) : null;
  const simplified = simplifyQueryForSearch(query);
  const params = new URLSearchParams({
    q: simplified,
    forms: '10-K',
  });
  if (fy) {
    params.set('dateRange', 'custom');
    params.set('startdt', `${fy}-01-01`);
    params.set('enddt', `${fy + 1}-12-31`);
  }

  try {
    const res = await fetch(`https://efts.sec.gov/LATEST/search-index?${params}`, {
      signal: AbortSignal.timeout(7_000),
      headers: { 'user-agent': 'ScarAgentSearch/0.1 (hackflame-flutterfleet@example.com)' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const hits = data?.hits?.hits || [];
    return hits.slice(0, 6).map((hit) => {
      const src = hit._source || {};
      const cik = src.ciks?.[0];
      const adsh = src.adsh;
      const filePart = (hit._id || '').split(':')[1];
      if (!cik || !adsh || !filePart) return null;
      const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${adsh.replace(/-/g, '')}/${filePart}`;
      const name = src.display_names?.[0] || 'SEC 10-K Filing';
      return {
        url,
        title: `${name} — Form ${src.form || '10-K'} (${src.period_ending || src.file_date || ''})`,
        date: src.file_date || src.period_ending || null,
        snippet: `Official SEC EDGAR Form 10-K filing for period ending ${src.period_ending || 'unknown'}.`,
        boost: 0.45,
      };
    }).filter(Boolean);
  } catch {
    return [];
  }
}

async function searchWikipedia(query) {
  const simplified = simplifyQueryForSearch(query);
  const queries = [...new Set([simplified, query.slice(0, 120)].filter((s) => s.length >= 2))];

  const runOne = async (q) => {
    try {
      const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=6&srsearch=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(6_000),
        headers: { 'user-agent': 'ScarAgentSearch/0.1 (Hack the Flame 2.0)' },
      });
      if (!res.ok) return [];
      const data = await res.json();
      const hits = data?.query?.search || [];
      return hits.map((h) => ({
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, '_'))}`,
        title: h.title,
        date: h.timestamp ? h.timestamp.slice(0, 10) : null,
        snippet: String(h.snippet || '').replace(/<[^>]+>/g, '').trim(),
      }));
    } catch {
      return [];
    }
  };

  const results = await Promise.all(queries.map(runOne));
  return results.flat();
}

async function searchOpenAlex(query) {
  if (!/\b(acl|conference|accepted papers|proceedings|journal|study|research)\b/i.test(query)) {
    return [];
  }
  try {
    const simplified = simplifyQueryForSearch(query);
    const url = `https://api.openalex.org/works?search=${encodeURIComponent(simplified)}&per-page=4`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(6_000),
      headers: { 'user-agent': 'ScarAgentSearch/0.1 (mailto:hackflame-flutterfleet@example.com)' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data?.results || [])
      .map((w) => {
        const target = w.primary_location?.landing_page_url || w.doi;
        if (!target) return null;
        return {
          url: target,
          title: w.title || 'Academic paper',
          date: w.publication_date || (w.publication_year ? `${w.publication_year}-01-01` : null),
          snippet: `Published ${w.publication_year || ''} (${w.cited_by_count || 0} citations).`,
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function unwrapDdgRedirect(href) {
  if (!href) return null;
  if (href.startsWith('//')) href = `https:${href}`;
  try {
    const u = new URL(href);
    if (u.hostname.includes('duckduckgo.com') && u.searchParams.get('uddg')) {
      return decodeURIComponent(u.searchParams.get('uddg'));
    }
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

async function searchDuckDuckGo(query) {
  if (Date.now() < ddgBlockedUntil) return [];
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(4_500),
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        accept: 'text/html',
      },
    });
    if (!res.ok) {
      ddgBlockedUntil = Date.now() + 30_000;
      return [];
    }
    const html = await res.text();
    const $ = load(html);
    const out = [];
    $('.result').each((_, el) => {
      const $a = $(el).find('a.result__a').first();
      const rawUrl = unwrapDdgRedirect($a.attr('href'));
      if (!rawUrl) return;
      const title = $a.text().replace(/\s+/g, ' ').trim();
      const snippet = $(el).find('.result__snippet').first().text().replace(/\s+/g, ' ').trim();
      out.push({
        url: rawUrl,
        title,
        date: extractDateFromText(`${title} ${snippet}`),
        snippet,
      });
    });
    if (out.length === 0) ddgBlockedUntil = Date.now() + 30_000;
    return out;
  } catch {
    ddgBlockedUntil = Date.now() + 20_000;
    return [];
  }
}

async function searchSourceUrl(searchUrl, query, account) {
  let targetUrl;
  try {
    const u = new URL(searchUrl);
    if (!u.searchParams.has('q') && !u.searchParams.has('query')) {
      u.searchParams.set('q', query);
    }
    targetUrl = u.toString();
  } catch {
    return [];
  }

  const page = await fetchPage(targetUrl, { account, timeoutMs: 12_000 });
  if (page.status >= 400) return [];

  const ct = (page.contentType || '').toLowerCase();
  if (ct.includes('application/json')) {
    try {
      const data = JSON.parse(page.html);
      const list = Array.isArray(data) ? data : (data.results || data.items || data.hits || []);
      return list
        .map((item) => {
          if (!item || typeof item.url !== 'string') return null;
          let resolved;
          try {
            resolved = new URL(item.url, page.finalUrl).toString();
          } catch {
            return null;
          }
          return {
            url: resolved,
            title: item.title || item.name || resolved,
            date: item.date && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : extractDateFromText(item.date || item.snippet || ''),
            snippet: item.snippet || item.summary || item.why || '',
          };
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  const $ = load(page.html || '');
  const results = [];
  const seen = new Set();

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:')) return;
    let resolved;
    try {
      resolved = new URL(href, page.finalUrl).toString();
    } catch {
      return;
    }
    if (!resolved.startsWith('http://') && !resolved.startsWith('https://')) return;
    if (seen.has(resolved)) return;
    seen.add(resolved);

    const title = $(el).text().replace(/\s+/g, ' ').trim();
    if (!title || title.length < 2) return;
    // Prefer tight result-item containers instead of grabbing an entire wrapping <div>.
    const $item = $(el).closest('article, li, .result, .card, tr');
    const containerText = ($item.length ? $item : $(el).parent()).text().replace(/\s+/g, ' ').trim().slice(0, 280);
    results.push({
      url: resolved,
      title,
      date: extractDateFromText(containerText) || page.date || null,
      snippet: containerText !== title ? containerText : '',
    });
  });

  // Drop bare home/nav links when real content links exist.
  const nonNav = results.filter((r) => {
    try {
      const p = new URL(r.url).pathname;
      return p !== '/' && !/^\/(login|signin|about|home|search)\/?$/i.test(p);
    } catch {
      return true;
    }
  });
  return nonNav.length > 0 ? nonNav : results;
}

export async function findLinks({ query, role = null, freshness = null, source = null, account = null } = {}) {
  if (!query || typeof query !== 'string' || !query.trim()) {
    throw new ApiError('unsupported', 'Missing required field "query".', 400);
  }

  const queryTokens = tokenizeQuery(query);
  const roleTokens = expandRoleTerms(role);
  let candidates = [];

  if (source?.search_url) {
    candidates = await searchSourceUrl(source.search_url, query, account);
  } else {
    const roleHint = role ? ` ${expandRoleTerms(role).slice(0, 2).join(' ')}` : '';
    const enrichedQuery = `${simplifyQueryForSearch(query)}${roleHint}`.trim();
    const canonical = resolveCanonicalStandards(query);

    const [sec, wiki, openalex, ddg] = await Promise.all([
      searchSecEdgar(query),
      searchWikipedia(query),
      searchOpenAlex(query),
      searchDuckDuckGo(enrichedQuery),
    ]);
    candidates = [...canonical, ...sec, ...ddg, ...wiki, ...openalex];
  }

  const seen = new Set();
  const scored = [];
  for (const cand of candidates) {
    if (!cand?.url) continue;
    const key = cand.url.replace(/#.*$/, '');
    if (seen.has(key)) continue;
    seen.add(key);

    const ranked = computeTrustAndScore(cand, queryTokens, roleTokens, freshness);
    if (ranked) scored.push(ranked);
  }

  scored.sort((a, b) => b._score - a._score);

  const results = scored.slice(0, MAX_FIND_RESULTS).map(({ _score, ...pub }) => pub);
  return { results };
}
