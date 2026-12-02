import app from './index';
import { FILES } from './static.generated';

const decoded = new Map<string, Uint8Array>();
function bytes(path: string): Uint8Array {
  let data = decoded.get(path);
  if (!data) {
    data = Uint8Array.from(atob(FILES[path].body), (ch) => ch.charCodeAt(0));
    decoded.set(path, data);
  }
  return data;
}

// Every address that is not an API call or a built file is a page of the single-page app.
app.get('*', (c) => {
  const path = new URL(c.req.url).pathname;
  const hit = FILES[path] ? path : '/index.html';
  return new Response(bytes(hit) as unknown as BodyInit, {
    headers: {
      'Content-Type': FILES[hit].type,
      // Built files carry a fingerprint in their name, so they can be cached for good; pages must stay fresh.
      'Cache-Control': hit.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

export default app;
