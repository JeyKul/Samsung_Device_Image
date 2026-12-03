// Vercel entry: index.html is served as a static file; vercel.json rewrites
// /api/product and /img/... here, passing the original path as ?__path=
import { handle } from '../app.js';

export async function GET(request) {
  const url = new URL(request.url);
  const path = url.searchParams.get('__path');
  if (path) {
    url.searchParams.delete('__path');
    url.pathname = path;
  }
  return handle(new Request(url, request), '');
}
