// Person B owns /find. The engine lives in src/find/; this file fits it to the server.
import { ApiError } from '../contract.js';
import { createFind, FindError } from '../find/index.mjs';
import { resolveAccountCookie } from '../reader/fetch.js';

const STATUS = { unsupported: 400, not_found: 404, blocked: 502, internal: 500 };
const find = createFind();
// Only for a local test site that the caller named itself.
const findLocal = createFind({ allowPrivate: true });

export async function findLinks(body) {
  try {
    const searchUrl = body?.source?.search_url;
    const site = URL.canParse(searchUrl) ? new URL(searchUrl) : null;
    let request = body;
    if (site && body.account) {
      const cookie = await resolveAccountCookie(site, body.account, 5_000);
      request = { ...body, account: { cookie } };
    }
    const local = site !== null && ['127.0.0.1', 'localhost', '[::1]'].includes(site.hostname);
    return await (local ? findLocal : find)(request);
  } catch (err) {
    if (err instanceof FindError) throw new ApiError(err.code, err.message, STATUS[err.code]);
    throw err;
  }
}
