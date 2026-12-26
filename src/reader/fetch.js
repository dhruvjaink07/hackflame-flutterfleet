import { createHash } from 'node:crypto';
import { ApiError, DEFAULT_TIMEOUT_MS } from '../contract.js';

const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 100;
const pageCache = new Map();

export function clearCache() {
  pageCache.clear();
}

function hashContent(text) {
  return createHash('sha256').update(text || '').digest('hex').slice(0, 16);
}

function validateUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new ApiError('invalid_request', 'Missing required field "url".', 400);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError('invalid_url', `Invalid URL: ${rawUrl}`, 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ApiError('invalid_url', 'Only http and https URLs are supported.', 400);
  }
  return parsed.toString();
}

function setCached(url, entry) {
  if (pageCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = pageCache.keys().next().value;
    pageCache.delete(oldestKey);
  }
  pageCache.set(url, entry);
}

export async function fetchPage(rawUrl, { timeoutMs = DEFAULT_TIMEOUT_MS, skipCache = false } = {}) {
  const url = validateUrl(rawUrl);
  const cached = pageCache.get(url);

  if (!skipCache && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { ...cached, cacheHit: true, changed: false };
  }

  const headers = {
    'user-agent': 'ScarAgentSearch/0.1 (+https://hack.produck.dev/flame)',
    accept: 'text/html,application/xhtml+xml,text/markdown,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5',
  };
  if (cached?.etag) {
    headers['if-none-match'] = cached.etag;
  }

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
      isTimeout ? 'timeout' : 'fetch_failed',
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
    setCached(url, refreshed);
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
    setCached(url, entry);
  }

  return entry;
}
