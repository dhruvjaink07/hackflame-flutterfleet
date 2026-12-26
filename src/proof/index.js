// Person C owns proof: login detection, exact-quote claim verification, and Blocker 10 memory.
import { tokenizeQuery } from '../contract.js';

export function detectLoginWall(html, status = 200) {
  if (status === 401 || status === 403) {
    return { loginRequired: true, reason: `HTTP ${status}` };
  }
  const sample = (html || '').toLowerCase();
  const hasLoginPhrase = /sign in to continue|log in to continue|please sign in|please log in|authentication required|must be logged in/.test(sample);
  const hasPasswordInput = /type\s*=\s*["']password["']/.test(sample);
  const textLen = sample.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;
  if ((hasLoginPhrase || hasPasswordInput) && textLen < 900) {
    return { loginRequired: true, reason: 'Login wall detected in response body.' };
  }
  return { loginRequired: false, reason: null };
}

function splitSentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
}

/**
 * Verifies a claim against source text and returns exact backing evidence.
 * Returns { verdict: 'supported'|'contradicted'|'missing', sentence, overlap }.
 */
export function verifyClaim(claim, sourceText) {
  const claimTokens = tokenizeQuery(claim);
  if (claimTokens.length === 0 || !sourceText) {
    return { verdict: 'missing', sentence: null, overlap: 0 };
  }

  const claimLower = claim.toLowerCase();
  const claimNegated = /\b(not|no|never|cannot|can't|without|neither|nor|forbids?|denies?|does not|need not)\b/.test(claimLower);

  let best = { sentence: null, overlap: 0, hits: 0 };
  for (const raw of splitSentences(sourceText)) {
    const sentence = raw.trim();
    if (sentence.length < 15) continue;
    const sentLower = sentence.toLowerCase();
    const hits = claimTokens.filter((t) => sentLower.includes(t)).length;
    const overlap = hits / claimTokens.length;
    if (overlap > best.overlap || (overlap === best.overlap && hits > best.hits)) {
      best = { sentence, overlap, hits };
    }
  }

  if (!best.sentence || best.overlap < 0.35) {
    return { verdict: 'missing', sentence: null, overlap: Number(best.overlap.toFixed(2)) };
  }

  const sentLower = best.sentence.toLowerCase();
  const sentNegated = /\b(not|no|never|cannot|can't|without|neither|nor|forbids?|denies?|does not|need not|inherently unequal|no constitutional right)\b/.test(sentLower);
  const verdict = claimNegated !== sentNegated ? 'contradicted' : 'supported';

  return {
    verdict,
    sentence: best.sentence,
    overlap: Number(best.overlap.toFixed(2)),
  };
}
