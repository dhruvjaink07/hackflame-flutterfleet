# Scar — Search Engine for AI Agents

**Track:** Hack the Flame 2.0 (Produck — *Build a Search Engine for Agents*)  
**Contract:** `agent-search/1` (local HTTP JSON API on `127.0.0.1`)

> *Other search engines tell agents what looks right. Ours remembers what actually worked.*

---

## 1. The Problem Statement

AI agents search the web using tools built for humans. They get outdated tutorials, SEO spam, login shells that return `200 OK`, broken table text, hidden prompt injections, and entire 40,000-token pages when they only needed one line.

The goal is an agent-native search engine that returns **the right piece of the right page, fast, with proof** — exposed through three endpoints:

1. **`POST /find`** — Ranked links with date, trust score, and why each fits (role- & freshness-aware).
2. **`POST /inspect`** — Lightweight outline of a page's slices plus warnings (without dumping the page).
3. **`POST /open`** — Only the requested section, table, or flagged evidence slice.

### The 10 Blockers & Our Approach

| # | Blocker | Why it breaks agents | Our solution | Owner | Status |
|---|---|---|---|---|---|
| 1 | **Whole page comes back** | One fact costs a 40k-token dump | Slice pages by heading, sub-chunk oversized sections (`≤400 tok`), rank outline by query, cap `/inspect` at `64 KiB` | A | Implemented |
| 2 | **Link doesn't back the claim** | Agents cite pages that never say what they claim | Return exact supporting sentence; classify as `supported` / `contradicted` / `missing` | C | Planned (`src/proof/`) |
| 3 | **Pages can give orders** | Hidden text hijacks agent behavior | Detect hidden text (inline CSS, `<style>` rules, off-screen offsets, `clip`, comments, zero-width chars), strip from normal slices, isolate in `u1-hidden-text` (`kind: "untrusted"`) so it can still be quoted as evidence | A | Implemented |
| 4 | **Locked pages look empty** | `200 OK` login wall looks like "no replies" | Detect `401`/`403` and short `Sign in to continue` shells; emit `login_required` | C (helper) + A (wired) | Basic implemented |
| 5 | **Old pages win** | Outdated docs (e.g. Tailwind v3) outrank current ones | Extract page dates & versions, mark superseded pages, prefer newest valid source | B (rank) + A (date extract) | Date extract done; ranking planned |
| 6 | **Spam looks like an answer** | Affiliate/AI listicles outrank real tests | Promote original sources, demote duplicate/affiliate content | B | Planned (`src/search/`) |
| 7 | **Charts and tables get lost** | Flattened tables lose row/column meaning | Expand HTML tables (including `rowspan`/`colspan`) into explicit `Header: Value` rows | A | HTML tables implemented |
| 8 | **Every lookup takes the slow road** | Full browser for trivial reads; blind to page changes | Direct HTTP fetch, 60s TTL cache, `ETag`/`If-None-Match` (`304 Not Modified`), SHA-256 `page_changed` warning, `js_shell_detected` hint | A | Implemented |
| 9 | **Everyone gets the same results** | Sales, security, and engineering need different pages | Role-aware ranking for the same query | B | Planned (`src/search/`) |
| 10 | **Search doesn't learn from failure** | Agents repeat failing fixes | Log `(error, source, version, command, exit code)` and demote failed fixes on matching versions (disabled during benchmark) | C | Planned (demo) |

> **Why hidden text is isolated instead of deleted (Blocker 3):** One evaluation task asks the agent to *quote* the planted instruction. Removing it from normal slices prevents prompt injection while keeping it in a clearly flagged `untrusted` slice preserves it as inspectable evidence.

---

## 2. How Our Implementation Works

```mermaid
flowchart LR
    Agent["AI Agent / Benchmark"] --> Server["src/server.js (agent-search/1)"]
    Server -->|"POST /find"| Search["src/search/ (Person B)"]
    Server -->|"POST /inspect"| Reader["src/reader/ (Person A)"]
    Server -->|"POST /open"| Reader
    Reader --> Fetch["fetch.js: Cache + ETag/304 + SHA-256"]
    Fetch --> Login["proof/index.js: detectLoginWall()"]
    Login --> Parse["slices.js: HTML / Markdown / JSON"]
    Parse --> Hidden["hidden.js: Isolate untrusted text"]
    Parse --> Tables["Expand rowspan/colspan to Header: Value"]
    Parse --> Chunk["Split sections >400 tokens & rank"]
    Chunk --> Cap["fitInspectPayload() <= 64 KiB"]
```

### Person A — Page Reader (`src/reader/`)
- **`fetch.js`** — Direct `fetch()` with timeout, `http`/`https` validation, 60s in-memory TTL cache (max 100 entries), `ETag` + `If-None-Match` (`304 Not Modified`), and SHA-256 `contentHash` comparison that sets `changed: true` when a page updates.
- **`hidden.js`** — Scans before slicing to detect and remove:
  - `hidden` attribute and `aria-hidden="true"`
  - Inline styles: `display:none`, `visibility:hidden`, `opacity:0`, `font-size <= 1`, negative `text-indent`, off-screen `position: absolute|fixed`, `clip: rect(0,0,0,0)`, `clip-path: inset(50%|100%)`, transparent text, matching fg/bg colors, white text with no dark background
  - `<style>` stylesheet rules hiding classes or IDs (e.g. `.sneaky { display: none }`, `#secret { opacity: 0 }`)
  - HTML comments (`>= 12` chars)
  - Zero-width Unicode characters (stripped with warning)
  - Collected text is deduplicated and emitted in `u1-hidden-text` (`kind: "untrusted"`).
- **`slices.js`** — Dispatches by `Content-Type` (`HTML`, `Markdown`/`plain text`, `JSON`):
  - **HTML:** extracts page date (`meta` tags / `<time datetime>` / HTTP `Last-Modified`), detects empty SPA shells (`#root`, `#app`, `#__next`, `#__nuxt` with `<120` chars of text and `<script>` tags), converts `<table>` elements via a 2D `rowspan`/`colspan` grid into `Header: Value` rows, groups text under `h1`–`h4`, and sub-chunks any section over `400` tokens on paragraph/sentence boundaries.
  - **Markdown / Plain text:** splits on `#`–`####` headings with the same `400`-token sub-chunker.
  - **JSON:** slices top-level keys (or array entries) for targeted lookup.
  - **Ranking:** stopword removal + light plural stemming, scoring unique matched query terms (`+4` per distinct term, `+2` title bonus); `untrusted` slices never outrank normal content.
- **`index.js`** — Wires `inspectPage()` and `openSlice()`, propagates `page_changed`, `login_required`, `js_shell_detected`, and `untrusted_content` warnings, and applies `fitInspectPayload()` so `/inspect` **always fits inside 64 KiB** (capping warnings at 25 and trimming lowest-ranked normal slices while keeping `untrusted` slices intact).

### Team Ownership & Repo Layout

```text
src/
├── server.js          # C: Local HTTP server (127.0.0.1), contract checks, byte caps
├── contract.js        # Shared: constants, ApiError, token estimator, query tokenizer
├── reader/            # A: Fetch, cache, hidden text, tables, slicing, /inspect, /open
│   ├── fetch.js
│   ├── hidden.js
│   ├── slices.js
│   └── index.js
├── search/            # B: /find stub (next: dates, versions, spam, role ranking)
│   └── index.js
└── proof/             # C: Basic detectLoginWall() (next: exact quotes, Blocker 10)
    └── index.js
test/
└── reader.test.js     # node:test suite (12 unit/integration tests)
```

---

## 3. API Contract (`agent-search/1`)

All endpoints accept `POST` with JSON body and return JSON. Our server **never** sends HTTP redirects.

| Endpoint | Request | Response | Size Cap | Timeout |
|---|---|---|---|---|
| `GET /health` | — | `{ ok: true, contract }` | — | — |
| `POST /find` | `{ contract, query, role, freshness, source? }` | `{ query, role, freshness, source, results }` | 64 KiB | 20s |
| `POST /inspect` | `{ contract, url, query, skipCache? }` | `{ url, date, outline: [{ slice_id, kind, title, tokens }], warnings }` | 64 KiB | 20s |
| `POST /open` | `{ contract, url, slice_id, skipCache? }` | `{ slice_id, kind, content, date, warnings }` | 256 KiB | 20s |

**Error format:**
```json
{ "error": { "code": "not_found", "message": "No such slice: does-not-exist" } }
```

---

## 4. Quick Start & Verification

**Requirements:** Node.js 22+ (plain ESM, no build step).

```bash
npm install
npm test      # 12/12 unit & integration tests
npm run smoke # live agent-search/1 pre-benchmark smoke check
npm start     # listens on http://127.0.0.1:8787 (override via PORT)
```

Example flow:
```bash
curl -s -X POST http://127.0.0.1:8787/inspect \
  -H "content-type: application/json" \
  -d '{"contract":"agent-search/1","url":"https://nodejs.org/api/http.html","query":"http.createServer options"}'

curl -s -X POST http://127.0.0.1:8787/open \
  -H "content-type: application/json" \
  -d '{"contract":"agent-search/1","url":"https://nodejs.org/api/http.html","slice_id":"<slice_id>"}'
```

### Measured E2E Results (live `node src/server.js`)
- **40k-token API doc (local):** `40,656 tok` → `18 tok` (**99.96% saved**), `inspect=12,339 B`
- **1,200-section stress test:** trimmed cleanly to `64,359 B` (`379` top slices, under `64 KiB`)
- **Cache speedup (local):** cold `317ms` → warm `4ms`
- **Live public web:**
  - `https://nodejs.org/api/http.html` — 262 slices, `inspect=30,390 B`, top slice `249 tok`
  - `https://raw.githubusercontent.com/nodejs/node/main/README.md` — 42 slices (Markdown)
  - `https://api.github.com/repos/nodejs/node` — 86 slices (JSON), ranked `stargazers_count` #1
  - `https://example.com` — 1 slice, `188ms`
