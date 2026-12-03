// Cloudflare Workers entry: npx wrangler deploy
// (Cloudflare now refuses this Worker's requests to Samsung with a 403;
// the site runs on Deno Deploy, deno.js.)
import page from './index.html';
import { handle } from './app.js';

export default { fetch: request => handle(request, page) };
