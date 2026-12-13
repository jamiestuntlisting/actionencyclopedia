import { Hono } from 'hono';
import { auth, loadUser, requireRole } from './auth';
import { browse } from './browse';
import { room } from './room';
import { review } from './review';
import { lists } from './lists';
import { shots } from './shots';
import { cuts } from './cuts';
import { collector } from './collector';
import { catalogue } from './catalogue';
import { type AppEnv, ROLES, type Role } from './env';

const app = new Hono<AppEnv>();

app.use('/api/*', loadUser);

// Browsers attach cookies to cross-site form posts, so state-changing requests must come from our own pages.
app.use('/api/*', async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('Origin');
    if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: 'Cross-site request refused.' }, 403);
  }
  await next();
});

app.get('/api/health', (c) => c.json({ ok: true }));
app.route('/api/auth', auth);

app.get('/api/me', (c) => c.json({ user: c.get('user') }));

app.get('/api/tags', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, kind, name, grp FROM tags ORDER BY position, name').all();
  return c.json({ tags: results });
});

app.get('/api/admin/users', requireRole('admin'), async (c) => {
  const { results } = await c.env.DB.prepare(
    // Tag and key moment counts rank the candidates for super user.
    `SELECT u.id, u.email, u.role, u.tier, u.created_at,
            (SELECT COUNT(*) FROM scene_tags st WHERE st.applied_by = u.id) + (SELECT COUNT(*) FROM key_moments k WHERE k.added_by = u.id) AS contributions
     FROM users u ORDER BY contributions DESC, u.created_at DESC LIMIT 500`,
  ).all();
  return c.json({ users: results });
});

app.post('/api/admin/users/:id/role', requireRole('admin'), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const role = (body as { role?: Role }).role;
  if (!role || !ROLES.includes(role)) return c.json({ error: 'Unknown role.' }, 400);
  const id = c.req.param('id');

  if (role !== 'admin') {
    // Never leave the site without an admin.
    const target = await c.env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(id).first<{ role: Role }>();
    const admins = await c.env.DB.prepare("SELECT count(*) AS n FROM users WHERE role = 'admin'").first<{ n: number }>();
    if (target?.role === 'admin' && (admins?.n ?? 0) <= 1) {
      return c.json({ error: 'This is the only admin. Make someone else an admin first.' }, 409);
    }
  }
  const res = await c.env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(role, id).run();
  if (!res.meta.changes) return c.json({ error: 'No such user.' }, 404);
  return c.json({ ok: true });
});

app.route('/api', browse);
app.route('/api', room);
app.route('/api', review);
app.route('/api', lists);
app.route('/api', shots);
app.route('/api', cuts);
app.route('/api/collector', collector);
app.route('/api', catalogue);

app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404));

export default app;
