import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { type AppEnv, type Env, type Role, type User, hasRole, now } from './env';

const SESSION_COOKIE = 'ae_session';
const STATE_COOKIE = 'ae_oauth_state';
const SESSION_SECONDS = 60 * 60 * 24 * 30;
const LOGIN_TOKEN_SECONDS = 60 * 15;
const MAX_LINKS_PER_HOUR = 5;

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const normaliseEmail = (raw: unknown) => (typeof raw === 'string' ? raw.trim().toLowerCase() : '');
const isEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;

async function findOrCreateUser(env: Env, email: string, method: 'email' | 'google'): Promise<string> {
  const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>();
  if (existing) return existing.id;
  const admins = (env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  // The very first account on a new site is its owner, so it starts as admin.
  const anyone = await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first();
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO users (id, email, signin_method, role, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, email, method, admins.includes(email) || !anyone ? 'admin' : 'user', now())
    .run();
  return id;
}

async function startSession(c: Context<AppEnv>, userId: string) {
  const token = randomToken();
  await c.env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), userId, now() + SESSION_SECONDS, now())
    .run();
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_SECONDS,
  });
}

async function sendLoginEmail(env: Env, email: string, link: string): Promise<boolean> {
  if (!env.RESEND_API_KEY) return false;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: email,
      subject: 'Your Action Encyclopedia sign-in link',
      text: `Sign in to Action Encyclopedia:\n\n${link}\n\nThis link works once and expires in 15 minutes. If you did not ask for it, ignore this email.`,
    }),
  });
  return res.ok;
}

/** Loads the signed-in user, if any, onto the request. */
export const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  let user: User | null = null;
  if (token) {
    user = await c.env.DB.prepare(
      `SELECT u.id, u.email, u.role, u.tier, u.credit_balance
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
      .bind(await sha256(token), now())
      .first<User>();
  }
  c.set('user', user);
  await next();
};

/** Rejects the request unless the user holds at least this role. */
export const requireRole = (min: Role): MiddlewareHandler<AppEnv> => async (c, next) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'Sign in to do this.' }, 401);
  if (!hasRole(user, min)) return c.json({ error: 'Your role does not allow this.' }, 403);
  await next();
};

export const auth = new Hono<AppEnv>();

auth.post('/email/start', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const email = normaliseEmail((body as { email?: unknown }).email);
  if (!isEmail(email)) return c.json({ error: 'Enter a valid email address.' }, 400);

  const recent = await c.env.DB.prepare('SELECT count(*) AS n FROM login_tokens WHERE email = ? AND created_at > ?')
    .bind(email, now() - 3600)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= MAX_LINKS_PER_HOUR) {
    return c.json({ error: 'Too many sign-in links requested. Try again in an hour.' }, 429);
  }

  const token = randomToken();
  await c.env.DB.prepare('INSERT INTO login_tokens (token_hash, email, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), email, now() + LOGIN_TOKEN_SECONDS, now())
    .run();
  const link = `${new URL(c.req.url).origin}/api/auth/email/verify?token=${token}`;

  // Showing the link on the page skips email, so off a developer's own machine it needs the preview key.
  const local = ['localhost', '127.0.0.1'].includes(new URL(c.req.url).hostname);
  const keyed = !!c.env.PREVIEW_KEY && (body as { preview_key?: unknown }).preview_key === c.env.PREVIEW_KEY;
  if (c.env.DEV_LOGIN_LINKS === 'true' && (keyed || (local && !c.env.PREVIEW_KEY))) return c.json({ ok: true, devLink: link });
  if (!(await sendLoginEmail(c.env, email, link))) {
    return c.json({ error: 'We could not send the sign-in email. Try again shortly.' }, 503);
  }
  return c.json({ ok: true });
});

auth.get('/email/verify', async (c) => {
  const token = c.req.query('token') ?? '';
  const hash = await sha256(token);
  // Claiming the token in one statement stops a link being used twice.
  const claimed = await c.env.DB.prepare(
    'UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email',
  )
    .bind(now(), hash, now())
    .first<{ email: string }>();
  if (!claimed) return c.redirect('/?signin=expired');
  await startSession(c, await findOrCreateUser(c.env, claimed.email, 'email'));
  return c.redirect('/');
});

auth.get('/google/start', (c) => {
  if (!c.env.GOOGLE_CLIENT_ID) return c.json({ error: 'Google sign-in is not set up yet.' }, 503);
  const state = randomToken();
  const origin = new URL(c.req.url).origin;
  setCookie(c, STATE_COOKIE, state, { httpOnly: true, secure: origin.startsWith('https:'), sameSite: 'Lax', path: '/', maxAge: 600 });
  const params = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${origin}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email',
    state,
  });
  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

auth.get('/google/callback', async (c) => {
  const expected = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: '/' });
  const code = c.req.query('code');
  if (!code || !expected || c.req.query('state') !== expected || !c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET) {
    return c.redirect('/?signin=failed');
  }
  const origin = new URL(c.req.url).origin;
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      code,
      client_id: c.env.GOOGLE_CLIENT_ID,
      client_secret: c.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${origin}/api/auth/google/callback`,
      grant_type: 'authorization_code',
    }),
  });
  if (!tokenRes.ok) return c.redirect('/?signin=failed');
  const { access_token } = (await tokenRes.json()) as { access_token?: string };
  const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${access_token}` },
  });
  if (!infoRes.ok) return c.redirect('/?signin=failed');
  const info = (await infoRes.json()) as { email?: string; email_verified?: boolean };
  const email = normaliseEmail(info.email);
  if (!info.email_verified || !isEmail(email)) return c.redirect('/?signin=failed');
  await startSession(c, await findOrCreateUser(c.env, email, 'google'));
  return c.redirect('/');
});

auth.post('/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});
