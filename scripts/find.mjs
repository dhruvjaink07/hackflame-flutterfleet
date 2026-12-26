// Try /find without a server:
//   node scripts/find.mjs "query" [--role "finance"] [--days 90] [--site https://.../search]
import { parseArgs } from "node:util";
import { createFind } from "../src/find/index.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { role: { type: "string" }, days: { type: "string" }, site: { type: "string" } } });
const started = performance.now();
try {
  const { results } = await createFind({ log: (m) => console.error(`  [${m}]`) })({
    contract: "agent-search/1",
    query: positionals.join(" "),
    role: values.role ?? null,
    freshness: values.days ? { max_age_days: Number(values.days) } : null,
    ...(values.site && { source: { search_url: values.site } }),
  });
  results.forEach((r, i) => console.log(`${i + 1}. ${r.title}\n   ${r.url}\n   ${r.date ?? "no date"} | trust ${r.trust} | ${r.why}`));
  console.log(`${results.length} results in ${Math.round(performance.now() - started)} ms`);
} catch (error) {
  console.error(error.code ?? "", error.message);
  process.exitCode = 1;
}
