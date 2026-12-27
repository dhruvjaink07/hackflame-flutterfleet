// Blocker 10: remember what failed, and move it down next time. Never deletes a result.
// OFF unless SCAR_MEMORY=1, so it stays off during benchmark runs.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { visibleText } from './html.js';

const MAX_RECORDS = 1000;

/** Hash of what a reader sees, so new CSRF tokens or scripts do not count as a change. */
export const pageHash = (html) => createHash('sha256').update(visibleText(String(html))).digest('hex');

const redact = (value) => value
  .replace(/\b(bearer)\s+[\w.~+/=-]+/gi, '$1 [redacted]')
  .replace(/((?:token|passw(?:or)?d|passwd|secret|api[-_]?key|access[-_]?key|authorization)["']?\s*[=:\s]\s*)(?!\[redacted\])(?!bearer\b)[^\s&"']+/gi, '$1[redacted]')
  .replace(/\b(sk|ghp|gho|github_pat|xox[abp])[-_][\w-]{8,}/g, '[redacted]')
  .replace(/(:\/\/)[^/\s@]+@/g, '$1[redacted]@');

const urlKey = (url) => redact(url.split('#')[0].replace(/\/+$/, ''));
const versionKey = (version) => String(version).trim().toLowerCase().replace(/^v(?=\d)/, '');
const versionsIn = (query) => [...query.matchAll(/(?<![\w.])v?(\d+\.\d+(?:\.\d+)*(?:-[a-z0-9.]*[a-z0-9])?)/gi)].map((m) => versionKey(m[1]));
const oneLine = (value, max) => value.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').replaceAll('"', "'").trim().slice(0, max);

export function createMemory({ enabled = process.env.SCAR_MEMORY === '1', file = null } = {}) {
  const records = new Map(); // url + version + command -> latest outcome
  const pages = new Map(); // url -> latest page hash seen

  if (enabled && file) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      for (const [k, v] of saved.records) records.set(k, v);
      for (const [k, v] of saved.pages) pages.set(k, v);
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('memory: saved file could not be read, starting empty');
    }
  }

  function save() {
    for (const map of [records, pages]) while (map.size > MAX_RECORDS) map.delete(map.keys().next().value);
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ records: [...records], pages: [...pages] }));
  }

  return {
    enabled,

    /** Called when the server sees a page, so old failures expire when it changes. */
    notePage(url, html) {
      if (!enabled || typeof html !== 'string') return;
      const key = urlKey(url);
      const hash = pageHash(html);
      if (pages.get(key) === hash) return;
      pages.set(key, hash);
      save();
    },

    report({ error = '', source, version, command, exit_code, page_hash = null }) {
      if (!enabled) return false;
      const url = urlKey(source);
      const record = {
        url,
        version: versionKey(version),
        command: redact(command),
        error: redact(error),
        exit_code,
        page_hash: page_hash ?? pages.get(url) ?? null,
      };
      // A later success of the same command replaces the failure.
      const key = JSON.stringify([url, record.version, record.command]);
      records.delete(key);
      records.set(key, record);
      save();
      return true;
    },

    /**
     * Failed results go below the others, with a reason. The version must match:
     * result.version if B gives one, else a version written in the query (or `version`).
     */
    rerank(results, { query = '', version } = {}) {
      if (!enabled) return results;
      const asked = version ? [versionKey(version)] : versionsIn(query);
      const good = [];
      const failed = [];
      for (const result of results) {
        const url = urlKey(result.url);
        const wanted = result.version ? [versionKey(result.version)] : asked;
        const current = result.page_hash ?? pages.get(url);
        const failure = [...records.values()].findLast((r) => r.url === url
          && r.exit_code !== 0
          && wanted.includes(r.version)
          && !(current && r.page_hash && current !== r.page_hash));
        if (!failure) {
          good.push(result);
          continue;
        }
        // The error text came from another agent: keep it short, quoted, on one line.
        const reason = `Failed before on version ${failure.version} (exit ${failure.exit_code}): "${oneLine(failure.error, 120)}".`;
        failed.push({
          ...result,
          trust: Number.isFinite(result.trust) ? result.trust / 2 : 0,
          why: `${reason} ${result.why ?? ''}`.trim().slice(0, 300),
        });
      }
      return [...good, ...failed];
    },
  };
}
