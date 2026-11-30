// User service: profile data. Credentials live in Auth, deliberately: a leak of
// the profile table must not expose password hashes.
import { createService, createPool, asyncHandler as ah } from '../../_shared/index.js';

import { crashOnStartFromEnv, scheduleCrash } from './fault.js';

const pool = createPool();
const { app, start, log } = createService({ name: 'user', pool });

// INTERNAL: called by Auth during registration. The gateway does not route to
// this endpoint (it only allow-lists GET /api/users/me).
app.post('/users', ah(async (req, res) => {
  const { email, name } = req.body ?? {};
  if (!email || !name) return res.status(400).json({ error: 'email and name required' });
  try {
    const { rows } = await pool.query(
      'INSERT INTO users (email, name) VALUES ($1, $2) RETURNING id, email, name, created_at',
      [email.toLowerCase(), name],
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'email already registered' }); // unique_violation
    throw err;
  }
}));

// The gateway verified the JWT and set x-user-id; this service trusts it
// because it is only reachable from inside the private network.
app.get('/users/me', ah(async (req, res) => {
  const id = Number(req.headers['x-user-id']);
  if (!id) return res.status(401).json({ error: 'unauthenticated' });
  const { rows } = await pool.query('SELECT id, email, name, created_at FROM users WHERE id = $1', [id]);
  if (!rows[0]) return res.status(404).json({ error: 'user not found' });
  res.json(rows[0]);
}));

// ---- Wishlist (server-side, so it follows the account, not the browser) -------
const meOr401 = (req, res) => {
  const id = Number(req.headers['x-user-id']);
  if (!id) res.status(401).json({ error: 'unauthenticated' });
  return id || null;
};

app.get('/users/me/wishlist', ah(async (req, res) => {
  const me = meOr401(req, res);
  if (!me) return;
  const { rows } = await pool.query('SELECT product_id FROM wishlist WHERE user_id = $1 ORDER BY added_at DESC', [me]);
  res.json({ product_ids: rows.map((r) => r.product_id) });
}));

app.put('/users/me/wishlist/:productId', ah(async (req, res) => {
  const me = meOr401(req, res);
  if (!me) return;
  const pid = Number(req.params.productId);
  if (!Number.isInteger(pid) || pid <= 0) return res.status(400).json({ error: 'bad product id' });
  const { rows: n } = await pool.query('SELECT COUNT(*)::int AS n FROM wishlist WHERE user_id = $1', [me]);
  if (n[0].n >= 100) return res.status(409).json({ error: 'wishlist is full (100 items)' });
  await pool.query('INSERT INTO wishlist (user_id, product_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [me, pid]);
  res.status(204).end();
}));

app.delete('/users/me/wishlist/:productId', ah(async (req, res) => {
  const me = meOr401(req, res);
  if (!me) return;
  await pool.query('DELETE FROM wishlist WHERE user_id = $1 AND product_id = $2', [me, Number(req.params.productId) || 0]);
  res.status(204).end();
}));

start();

// SEEDED FAULT F3 (off unless SEED_CRASH_ON_START=true) - see ./fault.js.
scheduleCrash({ enabled: crashOnStartFromEnv(), log });
