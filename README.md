# Scar — Search for Agents

Hack the Flame 2.0 (`agent-search/1`) local search engine that returns **the right piece of the right page**, with proof and hidden-instruction isolation.

## Requirements
- Node.js 22+
- No build step (plain ESM JavaScript)

## Quick start
```bash
npm install
npm test
npm start
```

Server listens on `http://127.0.0.1:8787` (override with `PORT`).

## Endpoints (`contract: "agent-search/1"`)

All endpoints accept `POST` with JSON body and return JSON (no HTTP redirects).

| Endpoint | Input | Output | Cap |
|---|---|---|---|
| `POST /find` | `{ query, role, freshness, source? }` | Ranked links with `url`, `title`, `date`, `trust`, `why` | 64 KiB |
| `POST /inspect` | `{ url, query }` | `{ url, date, outline, warnings }` | 64 KiB |
| `POST /open` | `{ url, slice_id }` | `{ slice_id, kind, content, date, warnings }` | 256 KiB |
| `GET /health` | — | `{ ok: true, contract }` | — |

Errors follow `{ "error": { "code": "...", "message": "..." } }`.

## Project structure & ownership

```
src/
├── server.js          # C: HTTP server, contract checks, size caps
├── contract.js        # Shared constants, token estimator, query tokenizer
├── reader/            # A (Page Reader): /inspect, /open
│   ├── fetch.js       # Direct fetch, 60s cache, ETag/304, content-hash change detection
│   ├── hidden.js      # Blocker 3: inline/CSS/comment/off-screen/clip/zero-width isolation
│   ├── slices.js      # Blockers 1 & 7: HTML/Markdown/JSON slicing, chunking, rowspan/colspan tables
│   └── index.js       # inspectPage() and openSlice()
├── search/            # B (Search & Ranking): /find (dates, versions, spam, roles)
└── proof/             # C (Proof & Delivery): exact quotes, login detection, failure memory
test/
└── reader.test.js     # node:test suite for reader & contract
```

## Key behaviors (Person A)
- **Blocker 1:** Slices pages by heading and sub-chunks sections over 400 tokens so `/open` returns only the relevant piece.
- **Blocker 3:** Strips hidden text from normal slices and preserves it in a flagged `u1-hidden-text` slice (`kind: "untrusted"`) so planted instructions never blend into content but can still be quoted as evidence.
- **Blocker 7:** Converts HTML tables (including `rowspan`/`colspan`) into `Header: Value` rows.
- **Blocker 8:** Direct HTTP fetch with 60s TTL cache, `ETag` / `If-None-Match` (`304 Not Modified`), and SHA-256 `page_changed` warnings.
- **Non-HTML:** Handles `text/markdown`, `text/plain`, and `application/json` responses alongside HTML.
- **JS shells:** Emits `js_shell_detected` when an SPA mount point (`#root`, `#__next`, etc.) renders nearly empty text.
