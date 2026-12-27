import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemory, pageHash } from '../src/proof/memory.js';
import { start } from '../demo/helpers.js';
import { fakeFind } from '../demo/fakes.js';

const A = 'https://a.test/fix';
const results = [{ url: A, title: 'A', trust: 0.8, why: 'first' }, { url: 'https://b.test/fix', title: 'B', trust: 0.7, why: 'second' }];
const failure = { error: '413 Payload Too Large', source: A, version: '2.3.0', command: 'do-fix', exit_code: 1, page_hash: null };
const order = (list) => list.map((r) => r.title).join('');
const query = 'upload 413 acme 2.3.0';

test('OFF by default', () => {
  const saved = process.env.SCAR_MEMORY;
  delete process.env.SCAR_MEMORY;
  const memory = createMemory();
  assert.equal(memory.report(failure), false);
  assert.deepEqual(memory.rerank(results, { query }), results);
  process.env.SCAR_MEMORY = '1';
  assert.equal(createMemory().enabled, true);
  if (saved === undefined) delete process.env.SCAR_MEMORY;
  else process.env.SCAR_MEMORY = saved;
});

test('a failure moves down with a reason and is not deleted', () => {
  const memory = createMemory({ enabled: true });
  memory.report(failure);
  const ranked = memory.rerank(results, { query });
  assert.equal(order(ranked), 'BA');
  assert.equal(ranked.length, 2);
  assert.match(ranked[1].why, /Failed before on version 2\.3\.0 \(exit 1\): "413 Payload Too Large"/);
  assert.equal(results[0].why, 'first', 'input list is not changed');
});

test('only the same version counts', () => {
  const memory = createMemory({ enabled: true });
  memory.report(failure);
  assert.equal(order(memory.rerank(results, { query: 'upload 413 acme 3.0.0' })), 'AB');
  assert.equal(order(memory.rerank(results, { query: 'upload 413 acme' })), 'AB');
  assert.equal(order(memory.rerank(results, { query: 'acme v2.3.0.' })), 'BA');
});

test('a changed page forgets old failures, new scripts do not', () => {
  const memory = createMemory({ enabled: true });
  memory.notePage(A, '<p>old fix</p>');
  memory.report(failure);
  memory.notePage(A, '<script>nonce=2</script><p>old fix</p>');
  assert.equal(order(memory.rerank(results, { query })), 'BA');
  memory.notePage(A, '<p>new fix</p>');
  assert.equal(order(memory.rerank(results, { query })), 'AB');
  assert.equal(order(memory.rerank([{ ...results[0], page_hash: pageHash('<p>old fix</p>') }, results[1]], { query })), 'BA');
});

test('success clears it; secrets are not stored; it survives a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scar-'));
  const file = join(dir, 'memory.json');
  const memory = createMemory({ enabled: true, file });
  memory.report({ ...failure, error: 'bad Authorization: Bearer abc123def', command: 'x --token=hunter2' });
  const reloaded = createMemory({ enabled: true, file });
  const ranked = reloaded.rerank(results, { query });
  assert.equal(order(ranked), 'BA');
  assert.doesNotMatch(ranked[1].why, /abc123def/);
  reloaded.report({ ...failure, command: 'x --token=hunter2', exit_code: 0 });
  assert.equal(order(reloaded.rerank(results, { query })), 'AB');
  rmSync(dir, { recursive: true });
});

test('POST /report then /find', async () => {
  const s = await start({ find: fakeFind, memory: createMemory({ enabled: true }) });
  const search = { query: 'upload 413 acme-sdk 2.3.0', role: null, freshness: null };
  const first = (await s.post('/find', search)).body.results[0];
  const res = await s.post('/report', { error: '413', source: first.url, version: '2.3.0', command: 'x', exit_code: 1, account: 'me' });
  assert.deepEqual(res.body, { saved: true });
  const again = (await s.post('/find', search)).body.results;
  assert.equal(again[1].url, first.url);
  assert.deepEqual(Object.keys(again[1]), ['url', 'title', 'date', 'trust', 'why']);
  assert.equal((await s.post('/report', { source: first.url })).status, 400);
  await s.close();

  const off = await start({ find: fakeFind, memory: createMemory({ enabled: false }) });
  const refused = await off.post('/report', { error: '413', source: first.url, version: '2.3.0', command: 'x', exit_code: 1 });
  assert.equal(refused.body.error.code, 'unsupported');
  await off.close();
});
