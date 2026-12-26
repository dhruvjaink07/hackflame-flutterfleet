// Person B owns /find: search, dates, versions, spam filtering, and role-aware ranking.
import { load } from 'cheerio';
import { ApiError, MAX_FIND_RESULTS, clampWhy, tokenizeQuery } from '../contract.js';
import { fetchPage } from '../reader/fetch.js';

const ROLE_KEYWORDS = {
  finance: ['pricing', 'price', 'cost', 'plan', 'free', 'allowance', 'charge', 'billing', 'million', 'usd', '10-k', 'balance'],
  sales: ['pricing', 'price', 'seat', 'plan', 'enterprise', 'discount', 'trial', 'billing', 'customers'],
  security: ['security', 'isolation', 'sandbox', 'breach', 'cve', 'vulnerability', 'encryption', 'kms', 'compliance', 'soc', 'v8', 'microvm', 'firecracker', 'isolate'],
  engineering: ['docs', 'documentation', 'api', 'limits', 'memory', 'cpu', 'rate', 'reference', 'sdk', 'manual', 'rfc', 'pep'],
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
  const qRatio = queryTokens.length > 0 ? qHits / queryTokens.length : 0;

  let roleBonus = 0;
  if (roleTokens.length > 0) {
    const rHits = roleTokens.filter((t) => combined.includes(t)).length;
    if (rHits > 0) {
      roleBonus = Math.min(0.6, rHits * 0.12);
      reasons.push('matches role intent');
    }
  }

  let freshnessBonus = 0;
  const age = daysOld(candidate.date);
  if (freshness && typeof freshness.max_age_days === 'number' && age !== null) {
    if (age <= freshness.max_age_days) {
      freshnessBonus = 0.2;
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
  const score = trust * 0.5 + qRatio * 0.9 + roleBonus + freshnessBonus;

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
    const containerText = $(el).closest('article, li, .result, .card, tr, div').text().replace(/\s+/g, ' ').trim().slice(0, 280);
    results.push({
      url: resolved,
      title,
      date: extractDateFromText(containerText) || page.date || null,
      snippet: containerText !== title ? containerText : '',
    });
  });

  return results;
}

async function searchDuckDuckGo(query) {
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        accept: 'text/html',
      },
    });
    if (!res.ok) return [];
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
    return out;
  } catch {
    return [];
  }
}

async function searchWikipedia(query) {
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(8_000),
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
    const enrichedQuery = `${query}${roleHint}`.trim();
    const [ddg, wiki] = await Promise.all([
      searchDuckDuckGo(enrichedQuery),
      searchWikipedia(query),
    ]);
    candidates = [...ddg, ...wiki];
  }

  // Deduplicate by normalized URL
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
