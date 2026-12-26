// What a role is looking for (blocker 9: everyone gets the same results).
// Roles are free text, so known job families add vocabulary and every other
// role still contributes its own words.
import { terms } from "./text.mjs";

const FAMILIES = [
  { match: /financ|account|cfo|procure|purchas|buyer|budget/i, search: "pricing", words: "pricing price paid cost billing charge fee plan monthly free allowance tier invoice" },
  { match: /secur|ciso|infosec|privacy|compliance|risk/i, search: "security model", words: "security isolation encryption vulnerability patch compliance threat sandbox key incident breach trust" },
  { match: /engineer|develop|devops|sre|architect|programm|technical/i, search: "limits", words: "limit quota memory cpu runtime api reference configuration developer documentation timeout maximum" },
  { match: /sales|account exec|business develop/i, search: "pricing customers", words: "pricing plan customer case study headcount enterprise seat" },
  { match: /legal|lawyer|counsel|attorney|paralegal/i, search: "terms", words: "terms agreement law regulation liability statute contract court" },
  { match: /market|growth|brand/i, search: "customer stories", words: "campaign audience brand customer story positioning" },
  { match: /support|customer success|help ?desk/i, search: "troubleshooting", words: "troubleshooting faq help error fix status contact" },
  { match: /disaster|relief|emergency|humanitarian/i, search: "emergency relief", words: "disaster relief emergency humanitarian shelter evacuation response feeding field aid deploy" },
  { match: /festival|event|concert|cater/i, search: "festival event catering", words: "festival event catering vendor hire rental crowd stall trailer licence outdoor" },
  { match: /community|local official|council|municipal|teacher|course|educat/i, search: "community course", words: "community course class teaching council grant programme workshop school public health lesson" },
  { match: /research|scien|academ|analyst|student/i, search: "study", words: "study data method results paper evidence dataset" },
  { match: /product manager|founder|ceo|executive/i, search: "overview", words: "overview comparison roadmap customer pricing benefit" },
];
const JOB_WORDS = new Set(terms("coordinator planner manager officer official lead head director specialist senior junior team person staff agent large open setting local"));

/** null for no role; otherwise extra search words and weighted vocabulary. */
export function roleProfile(role) {
  if (typeof role !== "string" || !role.trim()) return null;
  const families = FAMILIES.filter((f) => f.match.test(role)).slice(0, 2);
  const own = terms(role).filter((t) => !JOB_WORDS.has(t));
  const vocabulary = new Set([...own, ...families.flatMap((f) => terms(f.words))]);
  const search = families.length ? families[0].search : own.slice(0, 3).join(" ");
  // Words that belong to another job: "paid plan" says little about what security needs.
  const foreign = new Set(families.length ? FAMILIES.slice(0, 3).filter((f) => !families.includes(f)).flatMap((f) => terms(f.words)).filter((t) => !vocabulary.has(t)) : []);
  return { role: role.trim(), search, vocabulary, foreign };
}

/** The query as this role would type it: its subject plus the role's own words. */
export function roleQuery(profile, query) {
  const subject = query.split(/\s+/).filter((w) => !terms(w).some((t) => profile.foreign.has(t))).join(" ");
  return `${subject || query} ${profile.search}`;
}

/** 0..1. Title and URL count most: they say what the page is for. */
export function roleScore(profile, { titleTokens, urlTokens, bodyCounts, bodyLength }) {
  if (!profile) return 0;
  let head = 0;
  let body = 0;
  for (const t of profile.vocabulary) {
    if (titleTokens.has(t) || urlTokens.has(t)) head++;
    body += Math.min(6, bodyCounts.get(t) ?? 0);
  }
  const density = body / Math.max(150, Math.min(1500, bodyLength));
  return Math.min(1, Math.min(0.65, head * 0.35) + Math.min(0.35, density * 5));
}
