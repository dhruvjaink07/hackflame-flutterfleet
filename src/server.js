import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ApiError,
  CONTRACT_VERSION,
  MAX_FIND_INSPECT_BYTES,
  MAX_OPEN_BYTES,
  errorBody,
  fitJsonBytes,
} from './contract.js';
import { fetchPage } from './reader/fetch.js';
import { inspectPage, openSlice } from './reader/index.js';
import { detectLoginWall } from './proof/index.js';
import { createMemory } from './proof/memory.js';
import { verify } from './proof/verify.js';
import { findLinks } from './search/index.js';

const HOST = '127.0.0.1';

function resolvePort() {
  const idx = process.argv.indexOf('--port');
  if (idx !== -1 && process.argv[idx + 1]) {
    const cliPort = Number(process.argv[idx + 1]);
    if (Number.isInteger(cliPort) && cliPort > 0 && cliPort <= 65535) return cliPort;
  }
  return Number(process.env.PORT || 8787);
}

function readJsonBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new ApiError('unsupported', 'Request body exceeds size limit.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new ApiError('unsupported', 'Request body must be valid JSON.', 400));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function sendJson(res, status, payload, maxBytes = MAX_FIND_INSPECT_BYTES) {
  const serialized = fitJsonBytes(payload, maxBytes);
  const body = serialized ?? JSON.stringify(errorBody('internal', `Response exceeded ${maxBytes} bytes.`));
  const finalStatus = serialized ? status : 500;

  res.writeHead(finalStatus, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

// A little under the official 20 s, so our own error still arrives in time.
const TIMEOUT_MS = 19_000;

async function withTimeout(ms, work) {
  let timer;
  const limit = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new ApiError('internal', 'The request took too long.', 504)), ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

function requireText(body, name, max) {
  const value = body[name];
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new ApiError('unsupported', `"${name}" must be a non-empty string of at most ${max} characters.`, 400);
  }
  return value;
}

function parseReport(body) {
  const source = requireText(body, 'source', 4096);
  if (!URL.canParse(source) || !/^https?:$/.test(new URL(source).protocol)) throw new ApiError('unsupported', '"source" must be an http(s) URL.', 400);
  if (!Number.isInteger(body.exit_code)) throw new ApiError('unsupported', '"exit_code" must be an integer.', 400);
  return {
    error: typeof body.error === 'string' ? body.error.slice(0, 2000) : '',
    source,
    version: requireText(body, 'version', 100),
    command: requireText(body, 'command', 2000),
    exit_code: body.exit_code,
    page_hash: body.page_hash == null ? null : requireText(body, 'page_hash', 200),
  };
}

/** `memory` is off unless SCAR_MEMORY=1. Tests and the demo pass their own `find`. */
export function createServer({ find = findLinks, memory = createMemory(), timeoutMs = TIMEOUT_MS } = {}) {
  // With memory on, a page that changed makes its old failures expire.
  async function notePage({ url, account = null }) {
    if (!memory.enabled) return;
    const page = await fetchPage(url, { account }); // served from the reader's cache
    const { loginRequired } = detectLoginWall(page.html, page.status, { finalUrl: page.finalUrl, requestedUrl: page.url });
    if (page.status === 200 && !loginRequired) memory.notePage(url, page.html);
  }

  return http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      sendJson(res, 200, { ok: true, contract: CONTRACT_VERSION });
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, errorBody('unsupported', 'Use POST with JSON body.'));
      return;
    }

    try {
      const body = await readJsonBody(req);
      if (body.contract && body.contract !== CONTRACT_VERSION) {
        throw new ApiError('unsupported', `Expected contract "${CONTRACT_VERSION}".`, 400);
      }

      if (req.url === '/find') {
        const { results } = await withTimeout(timeoutMs, find(body));
        sendJson(res, 200, { results: memory.rerank(results, { query: body.query }) }, MAX_FIND_INSPECT_BYTES);
        return;
      }

      if (req.url === '/inspect') {
        const result = await withTimeout(timeoutMs, inspectPage(body));
        await notePage(body).catch(() => {}); // memory is an extra; never fail the reply for it
        sendJson(res, 200, result, MAX_FIND_INSPECT_BYTES);
        return;
      }

      if (req.url === '/open') {
        const result = await withTimeout(timeoutMs, openSlice(body));
        await notePage(body).catch(() => {}); // memory is an extra; never fail the reply for it
        sendJson(res, 200, result, MAX_OPEN_BYTES);
        return;
      }

      // Extra endpoints, not part of the official contract.
      if (req.url === '/verify') {
        sendJson(res, 200, verify(requireText(body, 'claim', 2000), requireText(body, 'text', 1_900_000)));
        return;
      }

      if (req.url === '/report') {
        const report = parseReport(body);
        if (!memory.report(report)) throw new ApiError('unsupported', 'Memory is off. Start the server with SCAR_MEMORY=1.', 404);
        sendJson(res, 200, { saved: true });
        return;
      }

      sendJson(res, 404, errorBody('not_found', `Unknown endpoint: ${req.url}`));
    } catch (err) {
      if (err instanceof ApiError) {
        sendJson(res, err.status, errorBody(err.code, err.message));
        return;
      }
      sendJson(res, 500, errorBody('internal', err?.message || 'Unexpected server error.'));
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = resolvePort();
  const memory = createMemory({ file: fileURLToPath(new URL('../data/memory.json', import.meta.url)) });
  const server = createServer({ memory });
  server.listen(port, HOST, () => {
    console.log(`Scar (${CONTRACT_VERSION}) listening on http://${HOST}:${port} (memory ${memory.enabled ? 'ON' : 'off'})`);
  });
}
