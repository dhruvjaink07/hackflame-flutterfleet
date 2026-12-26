// Person B owns /find (search, dates, versions, spam filtering, role-based ranking).
import { ApiError } from '../contract.js';

export async function findLinks({ query, role, freshness, source } = {}) {
  if (!query || typeof query !== 'string') {
    throw new ApiError('invalid_request', 'Missing required field "query".', 400);
  }

  return {
    query,
    role: role || 'general',
    freshness: freshness || 'any',
    source: source || null,
    results: [],
  };
}
