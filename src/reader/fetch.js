import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { ApiError, DEFAULT_TIMEOUT_MS } from '../contract.js';

const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 120;
const pageCache = new Map();
const originCookieJar = new Map();

export function clearCache() {
  pageCache.clear();
  originCookieJar.clear();
}

function hashContent(text) {
  return createHash('sha256').update(text || '').digest('hex').slice(0, 16);
}

function validateUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new ApiError('unsupported', 'Missing required field "url".', 400);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError('unsupported', `Invalid URL: ${rawUrl}`, 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ApiError('unsupported', 'Only http and https URLs are supported.', 400);
  }
  return parsed;
}

function setCached(key, entry) {
  if (pageCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = pageCache.keys().next().value;
    pageCache.delete(oldestKey);
  }
  pageCache.set(key, entry);
}

function extractSetCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [];
  if (list.length === 0) {
    const single = res.headers.get('set-cookie');
    if (single) list.push(single);
  }
  return list.map((c) => c.split(';')[0].trim()).filter(Boolean).join('; ');
}

function accountKey(account) {
  if (!account || typeof account !== 'object') return 'anon';
  const raw = `${account.cookie || ''}|${account.username || ''}|${account.login_url || ''}`;
  if (raw === '||') return 'anon';
  return hashContent(raw);
}

export async function resolveAccountCookie(targetUrl, account, timeoutMs) {
  if (!account || typeof account !== 'object') return '';
  if (account.cookie && typeof account.cookie === 'string' && account.cookie.trim()) {
    return account.cookie.trim();
  }

  const origin = targetUrl.origin;
  const cachedCookie = originCookieJar.get(`${origin}:${accountKey(account)}`);
  if (cachedCookie) return cachedCookie;

  if (!account.login_url || !account.username || !account.password) return '';
  let loginUrl;
  try {
    loginUrl = new URL(account.login_url);
  } catch {
    return '';
  }
  if (loginUrl.origin !== origin) return '';

  try {
    const getRes = await fetch(loginUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.min(timeoutMs, 8000)),
      headers: { 'user-agent': 'ScarAgentSearch/0.1' },
    });
    const initialCookies = extractSetCookies(getRes);
    const html = await getRes.text();
    const $ = load(html);
    const $form = $('form').first();
    const action = $form.attr('action') || loginUrl.pathname;
    const postUrl = new URL(action, loginUrl).toString();
    const formData = new URLSearchParams();

    $form.find('input').each((_, el) => {
      const name = $(el).attr('name');
      const type = ($(el).attr('type') || 'text').toLowerCase();
      if (!name) return;
      if (type === 'password') {
        formData.set(name, account.password);
      } else if (/user|email|login/i.test(name) || type === 'email') {
        formData.set(name, account.username);
      } else if (type === 'hidden') {
        formData.set(name, $(el).attr('value') || '');
      }
    });

    if (![...formData.keys()].some((k) => /pass/i.test(k))) {
      formData.set('username', account.username);
      formData.set('password', account.password);
    }

    const postHeaders = {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': 'ScarAgentSearch/0.1',
    };
    if (initialCookies) postHeaders.cookie = initialCookies;

    const postRes = await fetch(postUrl, {
      method: 'POST',
      body: formData.toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.min(timeoutMs, 8000)),
      headers: postHeaders,
    });
    const loginCookies = extractSetCookies(postRes) || initialCookies;
    if (loginCookies) {
      originCookieJar.set(`${origin}:${accountKey(account)}`, loginCookies);
    }
    return loginCookies;
  } catch {
    return '';
  }
}

export async function fetchPage(rawUrl, { timeoutMs = DEFAULT_TIMEOUT_MS, skipCache = false, account = null } = {}) {
  const parsed = validateUrl(rawUrl);
  const url = parsed.toString();
  const cacheKey = `${accountKey(account)}:${url}`;
  const cached = pageCache.get(cacheKey);

  if (!skipCache && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { ...cached, cacheHit: true, changed: false };
  }

  const cookie = await resolveAccountCookie(parsed, account, timeoutMs);
  const headers = {
    'user-agent': 'ScarAgentSearch/0.1 (+https://hack.produck.dev/flame)',
    accept: 'text/html,application/xhtml+xml,text/markdown,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5',
  };
  if (cookie) headers.cookie = cookie;
  if (cached?.etag) headers['if-none-match'] = cached.etag;

  let res;
  try {
    res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers,
    });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new ApiError(
      'internal',
      isTimeout ? `Timed out fetching ${url}` : `Failed to fetch ${url}: ${err?.message || 'network error'}`,
      isTimeout ? 504 : 502
    );
  }

  if (res.status === 304 && cached) {
    const refreshed = {
      ...cached,
      fetchedAt: Date.now(),
      cacheHit: true,
      changed: false,
      previousHash: cached.contentHash,
    };
    setCached(cacheKey, refreshed);
    return refreshed;
  }

  const contentType = res.headers.get('content-type') || '';
  const etag = res.headers.get('etag') || null;
  const lastModified = res.headers.get('last-modified');
  const date = lastModified && !Number.isNaN(Date.parse(lastModified))
    ? new Date(lastModified).toISOString().slice(0, 10)
    : null;
  const html = await res.text();
  const contentHash = hashContent(html);
  const changed = Boolean(cached && cached.contentHash && cached.contentHash !== contentHash);

  const entry = {
    url,
    finalUrl: res.url || url,
    status: res.status,
    contentType,
    date,
    etag,
    contentHash,
    previousHash: cached?.contentHash || null,
    changed,
    html,
    fetchedAt: Date.now(),
    cacheHit: false,
  };

  if (res.status >= 200 && res.status < 300) {
    setCached(cacheKey, entry);
  }

  return entry;
}
