// A tiny, safe, real program for the demo. It starts its own server on 127.0.0.1
// that rejects requests over 1 MB, then uploads 3 MB from memory. No files, no internet.
//   node demo/upload.js --max-body=100mb   fix 1: raises only the CLIENT limit -> fails
//   node demo/upload.js --chunked          fix 2: sends 1 MB pieces            -> works
import http from 'node:http';

const MB = 1024 * 1024;
const server = http.createServer((req, res) => {
  let size = 0;
  req.on('data', (chunk) => (size += chunk.length));
  req.on('end', () => res.writeHead(size > MB ? 413 : 200).end());
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}/upload`;

const file = Buffer.alloc(3 * MB);
const pieceSize = process.argv.includes('--chunked') ? MB : file.length;
let failed = false;
for (let at = 0; at < file.length && !failed; at += pieceSize) {
  const res = await fetch(url, { method: 'POST', body: file.subarray(at, at + pieceSize) });
  if (!res.ok) {
    console.error(`${res.status} ${res.statusText}: server limit is 1 MB per request`);
    failed = true;
  }
}
if (!failed) console.log('Uploaded 3 MB');
server.closeAllConnections();
server.close();
process.exitCode = failed ? 1 : 0;
