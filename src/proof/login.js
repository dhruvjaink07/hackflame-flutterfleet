// Blocker 4: is this a login page instead of the content that was asked for?
import { visibleText } from './html.js';

const LOGIN_PATH = /\/(log[-_]?in|sign[-_]?in|sso|users\/sign_in|accounts?\/login|auth\/login|session\/new)(\.\w+)?(\/|$)/i;
const LOGIN_HOST = /^(login|signin|sso|accounts|auth)\./i;
const DOC_PATH = /\/(docs?|blog|help|guides?|articles?|reference|learn|wiki|kb)\//i; // pages ABOUT login
const LOGIN_WORDS = /\b(log ?in|sign ?in|sign ?on)\b/i;
const THIN = 2000; // characters of text outside forms

function isLoginUrl(value) {
  const url = URL.parse(value ?? '');
  if (!url || DOC_PATH.test(url.pathname)) return false;
  return LOGIN_HOST.test(url.hostname) || LOGIN_PATH.test(url.pathname);
}

/** page: { status, finalUrl, html, requestedUrl? } */
export function detectLogin({ status, finalUrl, html = '', requestedUrl } = {}) {
  if (status === 401 || status === 403) return true;
  // If the caller says nothing was redirected, the URL alone proves nothing.
  if (requestedUrl !== finalUrl && isLoginUrl(finalUrl)) return true;

  const source = String(html).slice(0, 2_000_000)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const forms = source.match(/<form\b[\s\S]*?<\/form\s*>/gi) ?? [];
  const outside = visibleText(source.replace(/<(form|nav|header|footer)\b[\s\S]*?<\/\1\s*>/gi, ' '));
  const heading = visibleText((source.match(/<(title|h1)\b[^>]*>[\s\S]*?<\/\1\s*>/gi) ?? []).join(' '));
  const headingSaysLogin = LOGIN_WORDS.test(heading);
  // A login box hidden in the menu of a long article must not count.
  if (outside.length >= THIN && !headingSaysLogin) return false;

  if (/<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(source)) return true;

  const signInForm = forms.some((form) => /<input\b[^>]*\b(type|name|autocomplete)\s*=\s*["']?(email|user(name)?|login)\b/i.test(form)
    && (LOGIN_WORDS.test(visibleText(form)) || /\b(value|action)\s*=\s*["'][^"']*(log[-_ ]?in|sign[-_ ]?in)/i.test(form)));
  if (signInForm) return true;

  // "Please sign in to continue" and nothing else.
  return outside.length < 600 && /\b(please |you must |you need to )(log ?in|sign ?in)\b|\b(log ?in|sign ?in) (is )?(required|to (continue|view|access|read))\b/i.test(outside);
}

export const loginWarnings = (page) => (page && detectLogin(page) ? ['login_required'] : []);
