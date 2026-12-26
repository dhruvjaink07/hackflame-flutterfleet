// Person C owns proof (exact quote verification, login detection, blocker 10 memory).

export function detectLoginWall(html, status = 200) {
  if (status === 401 || status === 403) {
    return { loginRequired: true, reason: `HTTP ${status}` };
  }
  const sample = (html || '').toLowerCase();
  const hasLoginPhrase = /sign in to continue|log in to continue|please log in|authentication required/.test(sample);
  const textLen = sample.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;
  if (hasLoginPhrase && textLen < 600) {
    return { loginRequired: true, reason: 'Login wall detected in response body.' };
  }
  return { loginRequired: false, reason: null };
}
