import { createServer } from '../src/server.js';

export async function start(options) {
  const server = createServer(options);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    async post(path, body, { raw = false, method = 'POST' } = {}) {
      const res = await fetch(base + path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'GET' ? undefined : raw ? body : JSON.stringify({ contract: 'agent-search/1', ...body }),
      });
      const text = await res.text();
      return { status: res.status, body: JSON.parse(text), bytes: Buffer.byteLength(text) };
    },
    close: () => new Promise((done) => server.close(done)),
  };
}
