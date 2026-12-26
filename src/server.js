import http from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  ApiError,
  CONTRACT_VERSION,
  MAX_FIND_INSPECT_BYTES,
  MAX_OPEN_BYTES,
  errorBody,
  fitJsonBytes,
} from './contract.js';
import { inspectPage, openSlice } from './reader/index.js';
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

function readJsonBody(req, limitBytes = 1024 * 1024) {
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

export function createServer() {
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
        const result = await findLinks(body);
        sendJson(res, 200, result, MAX_FIND_INSPECT_BYTES);
        return;
      }

      if (req.url === '/inspect') {
        const result = await inspectPage(body);
        sendJson(res, 200, result, MAX_FIND_INSPECT_BYTES);
        return;
      }

      if (req.url === '/open') {
        const result = await openSlice(body);
        sendJson(res, 200, result, MAX_OPEN_BYTES);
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
  const server = createServer();
  server.listen(port, HOST, () => {
    console.log(`Scar (${CONTRACT_VERSION}) listening on http://${HOST}:${port}`);
  });
}
