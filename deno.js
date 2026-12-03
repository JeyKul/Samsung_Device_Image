// Deno Deploy entry (also runs locally: deno run --allow-net --allow-read deno.js)
import { handle } from './app.js';

const page = await Deno.readTextFile(new URL('./index.html', import.meta.url));
Deno.serve(request => handle(request, page));
