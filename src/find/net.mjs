// Bounded page fetching. Person A's reader can replace this by passing
// `fetchPage` to createFind().
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

const USER_AGENT = "AgentSearchEngine/0.1 (hackathon research prototype)";

function privateAddress(ip) {
  if (ip.includes(":")) {
    const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    return v4 ? privateAddress(v4[1]) : /^(::1?$|f[cd]|fe[89ab])/i.test(ip);
  }
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128);
}

/** Search results are untrusted: never let one point the engine at the local network. */
async function assertPublic(url) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map((x) => x.address);
  if (!ips.length || ips.some(privateAddress)) throw new Error("blocked: private address");
}

/**
 * GET with a time limit, a size cap and checked redirects.
 * `cookie` is only ever sent to the origin it was given for.
 */
export async function fetchText(url, { signal, timeoutMs = 5000, maxBytes = 1_500_000, headers = {}, cookie, allowPrivate = false } = {}) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const origin = new URL(url).origin;
  let current = new URL(url);
  for (let hop = 0; hop < 6; hop++) {
    if (!/^https?:$/.test(current.protocol)) throw new Error("unsupported protocol");
    if (!allowPrivate) await assertPublic(current);
    const sameOrigin = current.origin === origin;
    const response = await fetch(current, {
      redirect: "manual",
      signal: stop,
      headers: { "User-Agent": USER_AGENT, "Accept-Language": "en", ...(sameOrigin ? headers : {}), ...(sameOrigin && cookie ? { Cookie: cookie } : {}) },
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      void response.body?.cancel().catch(() => {});
      current = new URL(location, current);
      continue;
    }
    const type = response.headers.get("content-type") ?? "";
    if (type && !/text|json|xml|html/i.test(type)) {
      void response.body?.cancel().catch(() => {});
      return { url: current.href, status: response.status, type, body: "" };
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= maxBytes) break;
    }
    return { url: current.href, status: response.status, type, body: Buffer.concat(chunks).toString("utf8") };
  }
  throw new Error("too many redirects");
}
