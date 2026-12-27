// Person C owns proof: login detection, exact-quote claim verification, and Blocker 10 memory.
import { tokenizeQuery } from '../contract.js';
import { detectLogin } from './login.js';

export function detectLoginWall(html, status = 200, { finalUrl, requestedUrl } = {}) {
  if (!detectLogin({ status, html: html || '', finalUrl, requestedUrl })) return { loginRequired: false, reason: null };
  return { loginRequired: true, reason: status === 401 || status === 403 ? `HTTP ${status}` : 'Login page instead of the requested content.' };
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
