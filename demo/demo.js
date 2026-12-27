// Agent A tries a fix and fails. Agent B runs the same search and gets it right first time.
// The search results are FAKE (fakes.js). The fixes are REALLY run: upload.js.
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createMemory } from '../src/proof/memory.js';
import { start } from './helpers.js';
import { FIXES, fakeFind } from './fakes.js';

const VERSION = '2.3.0';
const search = { query: `upload fails with 413, acme-sdk ${VERSION}`, role: null, freshness: null };

/** Runs the fix for real and returns what actually happened. */
function run(args) {
  const script = join(import.meta.dirname, 'upload.js');
  return new Promise((done) => {
    execFile(process.execPath, [script, ...args], { timeout: 15_000 }, (err, stdout, stderr) => {
      done({
        exit_code: err ? (Number.isInteger(err.code) ? err.code : -1) : 0,
        output: (err ? stderr || err.message : stdout).trim(),
      });
    });
  });
}

const server = await start({ find: fakeFind, memory: createMemory({ enabled: true }) });

async function agent(name) {
  console.log(`\n=== ${name} ===  search: "${search.query}"`);
  const { results } = (await server.post('/find', search)).body;
  results.forEach((r, i) => {
    console.log(`  ${i + 1}. ${r.title}`);
    const warning = r.why.match(/^Failed before .*?"\./)?.[0];
    if (warning) console.log(`     ! ${warning.replace('): "', '):\n       "')}`);
  });

  const args = FIXES[results[0].url];
  const command = `node demo/upload.js ${args.join(' ')}`;
  console.log(`  $ ${command}`);
  const { exit_code, output } = await run(args);
  console.log(`  ${output}`);
  console.log(`  exit code ${exit_code} -> ${exit_code === 0 ? 'WORKED' : 'FAILED'}`);

  const saved = await server.post('/report', {
    error: exit_code === 0 ? '' : output,
    source: results[0].url,
    version: VERSION,
    command,
    exit_code,
  });
  if (saved.status !== 200) throw new Error(`/report failed: ${saved.body.error.code}`);
  console.log('  saved with POST /report');
  return exit_code;
}

const a = await agent('Agent A');
const b = await agent('Agent B');
await server.close();
const passed = a === 1 && b === 0;
console.log(passed ? '\nAgent B learned from Agent A: right fix on the first try.' : '\nDEMO FAILED');
process.exitCode = passed ? 0 : 1;
