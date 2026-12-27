import test from 'node:test';
import assert from 'node:assert/strict';
import { detectLogin } from '../src/proof/login.js';
import http from 'node:http';
import { start } from '../demo/helpers.js';

const url = 'https://app.example.com/reports';
const article = `<article><h1>Rate limits</h1><p>${'Useful documentation text. '.repeat(120)}</p></article>`;
const page = (html, extra = {}) => ({ status: 200, finalUrl: url, html, ...extra });

const flagged = {
  '401': page('', { status: 401 }),
  '403': page('Forbidden', { status: 403 }),
  'password field': page('<h1>Welcome</h1><form><input name=u><input type="password"></form>'),
  'email-only sign-in form': page('<form action="/x"><input type="email"><button>Sign in</button></form>'),
  'redirect to login URL': page('<div id="app"></div>', { finalUrl: 'https://app.example.com/login?next=%2Freports' }),
  'login host': page('', { finalUrl: 'https://login.example.com/' }),
  'text wall': page('<p>Please sign in to continue.</p>'),
};
const clean = {
  'small Sign in link': page(`<header><a href="/login">Sign in</a></header>${article}`),
  'short page with a Sign in link': page('<a href="/login">Sign in</a><h1>Status</h1><p>All systems normal.</p>'),
  'hidden login box on a long page': page(`<form><input type="email"><input type="password"><button>Log in</button></form>${article}`),
  'docs about login': page(article, { finalUrl: 'https://example.com/docs/login' }),
  'newsletter form': page('<h1>Blog</h1><form><input type="email"><button>Subscribe</button></form>'),
  'password only inside a script': page('<p>Demo</p><script>"<input type=password>"</script>'),
  '404': page('Not found', { status: 404 }),
};

test('login pages are flagged', () => {
  for (const [name, input] of Object.entries(flagged)) assert.equal(detectLogin(input), true, name);
});

test('normal pages are not flagged', () => {
  for (const [name, input] of Object.entries(clean)) assert.equal(detectLogin(input), false, name);
});

test('a redirect to a login page is reported, not shown as an empty page', async () => {
  const site = http.createServer((req, res) => {
    if (req.url === '/reports') res.writeHead(302, { location: '/login' }).end();
    else res.writeHead(200, { 'content-type': 'text/html' }).end('<div id="app">Welcome</div>');
  });
  await new Promise((done) => site.listen(0, '127.0.0.1', done));
  const s = await start();
  const target = `http://127.0.0.1:${site.address().port}/reports`;
  const inspected = await s.post('/inspect', { url: target, query: 'q' });
  assert.equal(inspected.body.warnings[0].code, 'login_required');
  const opened = await s.post('/open', { url: target, slice_id: 's1' });
  assert.equal(opened.body.error.code, 'blocked');
  await s.close();
  site.closeAllConnections();
  site.close();
});

test('a slow search gets our own error before the official limit', async () => {
  const s = await start({ find: () => new Promise(() => {}), timeoutMs: 50 });
  const res = await s.post('/find', { query: 'q', role: null, freshness: null });
  assert.deepEqual([res.status, res.body.error.code], [504, 'internal']);
  await s.close();
});
