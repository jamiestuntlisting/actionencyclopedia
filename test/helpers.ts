import { readFileSync, readdirSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import app from '../src/worker/index';
import type { Env } from '../src/worker/env';

/** A fresh in-memory database with every migration applied. */
export async function makeEnv(vars: Partial<Env> = {}) {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response(null); } }',
    d1Databases: { DB: crypto.randomUUID() },
    r2Buckets: ['SHOTS'],
  });
  const db = (await mf.getD1Database('DB')) as unknown as D1Database;
  for (const file of readdirSync('migrations').sort()) {
    const sql = readFileSync(`migrations/${file}`, 'utf8').replace(/^\s*--.*$/gm, '');
    const statements = sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean);
    await db.batch(statements.map((s) => db.prepare(s)));
  }
  const env: Env = { DB: db, SHOTS: (await mf.getR2Bucket('SHOTS')) as unknown as R2Bucket, DEV_LOGIN_LINKS: 'true', ...vars };
  return { env, dispose: () => mf.dispose() };
}

/** A browser-like client that keeps cookies between requests. */
export function client(env: Env) {
  let cookie = '';
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await app.request(`http://localhost${path}`, { ...init, headers: { ...(init.headers as object), cookie } }, env);
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    return res;
  };
  const post = (path: string, body?: unknown) =>
    call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const signIn = async (email: string) => {
    const { devLink } = (await (await post('/api/auth/email/start', { email })).json()) as { devLink: string };
    return call(new URL(devLink).pathname + new URL(devLink).search);
  };
  const me = async () => ((await (await call('/api/me')).json()) as { user: { id: string; email: string; role: string } | null }).user;
  return { call, post, signIn, me };
}
