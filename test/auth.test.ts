import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { client, makeEnv } from './helpers';

let ctx: Awaited<ReturnType<typeof makeEnv>>;
beforeEach(async () => { ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com' }); });
afterEach(() => ctx.dispose());

describe('email sign-in', () => {
  it('signs a new person in as a regular user on the free tier', async () => {
    await client(ctx.env).signIn('boss@example.com');
    const c = client(ctx.env);
    expect(await c.me()).toBeNull();
    const res = await c.signIn('  Fan@Example.com ');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    expect(await c.me()).toMatchObject({ email: 'fan@example.com', role: 'user', tier: 'student_film' });
  });

  it('lets a sign-in link be used only once', async () => {
    const first = client(ctx.env);
    const { devLink } = (await (await first.post('/api/auth/email/start', { email: 'fan@example.com' })).json()) as { devLink: string };
    const path = new URL(devLink).pathname + new URL(devLink).search;
    await first.call(path);
    const second = client(ctx.env);
    const res = await second.call(path);
    expect(res.headers.get('location')).toBe('/?signin=expired');
    expect(await second.me()).toBeNull();
  });

  it('rejects an expired link', async () => {
    const c = client(ctx.env);
    const { devLink } = (await (await c.post('/api/auth/email/start', { email: 'fan@example.com' })).json()) as { devLink: string };
    await ctx.env.DB.prepare('UPDATE login_tokens SET expires_at = 1').run();
    const res = await c.call(new URL(devLink).pathname + new URL(devLink).search);
    expect(res.headers.get('location')).toBe('/?signin=expired');
  });

  it('rejects a bad email and limits links per hour', async () => {
    const c = client(ctx.env);
    expect((await c.post('/api/auth/email/start', { email: 'nope' })).status).toBe(400);
    for (let i = 0; i < 5; i++) expect((await c.post('/api/auth/email/start', { email: 'fan@example.com' })).status).toBe(200);
    expect((await c.post('/api/auth/email/start', { email: 'fan@example.com' })).status).toBe(429);
  });

  it('does not reveal the link, and reports failure, when email is not configured', async () => {
    const c = client({ ...ctx.env, DEV_LOGIN_LINKS: 'false' });
    const res = await c.post('/api/auth/email/start', { email: 'fan@example.com' });
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty('devLink');
  });

  it('on a public address, shows the link on the page only with the preview key', async () => {
    const { default: app } = await import('../src/worker/index');
    const ask = (env: object, body: object) =>
      app.request('https://preview.example/api/auth/email/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'fan@example.com', ...body }) }, env);
    expect((await ask(ctx.env, {})).status).toBe(503);
    const keyed = { ...ctx.env, PREVIEW_KEY: 'sesame' };
    expect((await ask(keyed, {})).status).toBe(503);
    expect((await ask(keyed, { preview_key: 'wrong' })).status).toBe(503);
    expect(await (await ask(keyed, { preview_key: 'sesame' })).json()).toHaveProperty('devLink');
  });

  it('signs out', async () => {
    const c = client(ctx.env);
    await c.signIn('fan@example.com');
    await c.post('/api/auth/logout');
    expect(await c.me()).toBeNull();
  });

  it('refuses state-changing requests from another site', async () => {
    const c = client(ctx.env);
    const res = await c.call('/api/auth/logout', { method: 'POST', headers: { Origin: 'https://evil.example' } });
    expect(res.status).toBe(403);
  });
});

describe('roles', () => {
  it('makes a listed email an admin on first sign-in', async () => {
    const c = client(ctx.env);
    await c.signIn('boss@example.com');
    expect((await c.me())?.role).toBe('admin');
  });

  it('makes the first account on a new site an admin, and nobody after', async () => {
    const first = client(ctx.env);
    await first.signIn('owner@example.com');
    expect((await first.me())?.role).toBe('admin');
    const second = client(ctx.env);
    await second.signIn('fan@example.com');
    expect((await second.me())?.role).toBe('user');
  });

  it('keeps admin screens from visitors and regular users', async () => {
    await client(ctx.env).signIn('boss@example.com');
    const visitor = client(ctx.env);
    expect((await visitor.call('/api/admin/users')).status).toBe(401);
    const user = client(ctx.env);
    await user.signIn('fan@example.com');
    expect((await user.call('/api/admin/users')).status).toBe(403);
    const id = (await user.me())!.id;
    expect((await user.post(`/api/admin/users/${id}/role`, { role: 'admin' })).status).toBe(403);
  });

  it('lets an admin grant super user, and refuses unknown roles', async () => {
    await client(ctx.env).signIn('owner@example.com');
    const fan = client(ctx.env);
    await fan.signIn('fan@example.com');
    const fanId = (await fan.me())!.id;
    const boss = client(ctx.env);
    await boss.signIn('boss@example.com');
    expect((await boss.post(`/api/admin/users/${fanId}/role`, { role: 'wizard' })).status).toBe(400);
    expect((await boss.post(`/api/admin/users/${fanId}/role`, { role: 'super_user' })).status).toBe(200);
    expect((await fan.me())?.role).toBe('super_user');
    expect((await boss.post('/api/admin/users/missing/role', { role: 'team' })).status).toBe(404);
  });

  it('will not demote the only admin', async () => {
    const boss = client(ctx.env);
    await boss.signIn('boss@example.com');
    const id = (await boss.me())!.id;
    expect((await boss.post(`/api/admin/users/${id}/role`, { role: 'user' })).status).toBe(409);
    expect((await boss.me())?.role).toBe('admin');
  });
});

describe('vocabulary', () => {
  it('is seeded with 16 action types and 14 style tags', async () => {
    const res = await client(ctx.env).call('/api/tags');
    const { tags } = (await res.json()) as { tags: { kind: string }[] };
    expect(tags.filter((t) => t.kind === 'action_type')).toHaveLength(16);
    expect(tags.filter((t) => t.kind === 'style')).toHaveLength(14);
  });
});
