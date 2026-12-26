export const CONTRACT_VERSION = 'agent-search/1';
export const MAX_FIND_INSPECT_BYTES = 64 * 1024;
export const MAX_OPEN_BYTES = 256 * 1024;
export const DEFAULT_TIMEOUT_MS = 20_000;

export class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function errorBody(code, message) {
  return { error: { code, message } };
}

export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her',
  'was', 'one', 'our', 'out', 'has', 'have', 'how', 'many', 'does', 'this',
  'that', 'with', 'from', 'what', 'when', 'where', 'which', 'who', 'will',
  'would', 'should', 'could', 'into', 'about', 'than', 'then', 'them', 'they',
]);

function stemToken(word) {
  if (word.length > 4 && word.endsWith('s') && !word.endsWith('ss')) {
    return word.slice(0, -1);
  }
  return word;
}

export function tokenizeQuery(query) {
  if (!query || typeof query !== 'string') return [];
  return [...new Set(
    query
      .toLowerCase()
      .replace(/[^a-z0-9\s_-]/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length > 1 && !STOPWORDS.has(word))
      .map(stemToken)
  )];
}

export function fitJsonBytes(payload, maxBytes) {
  const raw = JSON.stringify(payload);
  return Buffer.byteLength(raw, 'utf8') <= maxBytes ? raw : null;
}
