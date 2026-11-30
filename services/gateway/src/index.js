// API gateway: the only backend entry point for the browser.
// Responsibilities: (1) allow-list what is publicly reachable, (2) verify JWTs
// and roles, (3) route. Business logic stays in the services - the gateway
// stays thin.
import { createProxyMiddleware } from 'http-proxy-middleware';
import { createService } from '../../_shared/index.js';
import { createStatus } from './status.js';
import { createAuth, stripIdentityHeaders } from './auth.js';

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET is required');

const URLS = {
  auth: process.env.AUTH_SERVICE_URL || 'http://auth:3000',
  product: process.env.PRODUCT_SERVICE_URL || 'http://product:3000',
  order: process.env.ORDER_SERVICE_URL || 'http://order:3000',
  orders: process.env.ORDERS_SERVICE_URL || 'http://orders:3000',
  user: process.env.USER_SERVICE_URL || 'http://user:3000',
};

// parseBody:false - a proxy must stream the raw request body to the upstream.
const { app, start, log } = createService({ name: 'gateway', parseBody: false });
const status = createStatus({ urls: URLS });

// SECURITY: downstream services trust x-user-id. Strip any client-supplied
// value on EVERY request so identity can only come from a verified JWT.
app.use(stripIdentityHeaders);
const { requireAuth, optionalAuth, requireAdmin } = createAuth(JWT_SECRET);

// One proxy per upstream. Failure to reach the upstream becomes a 502 with a
// logged reason - "gateway can't reach order service" is a classic incident.
// Every response (and every 502) also feeds the customer status badge.
const proxyTo = (name) =>
  createProxyMiddleware({
    target: URLS[name],
    changeOrigin: true,
    pathRewrite: { '^/api': '' }, // /api/orders -> /orders on the service
    proxyTimeout: 5000,
    on: {
      proxyRes: (proxyRes) => status.record(name, proxyRes.statusCode),
      error: (err, req, res) => {
        status.record(name, 502);
        log.error({ request_id: req.id, upstream: URLS[name], err: err.message }, 'upstream_error');
        if (res.writeHead && !res.headersSent) {
          res.locals && (res.locals.error = `upstream_error: ${err.message}`);
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'bad_gateway', upstream: URLS[name] }));
        }
      },
    },
  });

const auth = proxyTo('auth');
const product = proxyTo('product');
const order = proxyTo('order');
const orders = proxyTo('orders');
const user = proxyTo('user');

// ---- Explicit allow-list ---------------------------------------------------
// WHY not a catch-all `app.use('/api/users', proxy)`: services have INTERNAL
// endpoints (POST /users, POST /products/reserve, ...). Listing public routes
// one by one makes them unreachable from outside by construction.
app.post('/api/auth/register', auth);
app.post('/api/auth/login', auth);

app.get('/api/products', product); // ?q=&category=&minPrice=&maxPrice=&inStock=&minRating=&sort=
app.get('/api/products/:id', product);

// Reviews: written by Order (verified-buyer check), read from the Orders read service.
app.get('/api/products/:id/reviews', optionalAuth, orders);
app.post('/api/products/:id/reviews', requireAuth, order);
app.get('/api/products/:id/also-bought', orders);

// Public: the storefront asks the ORDER service which promo codes exist, rather
// than hardcoding a list that could drift from the server's. On its own path,
// not under /api/orders, which is routed to the read service.
app.get('/api/promo-codes', order);

app.get('/api/users/me', requireAuth, user);
app.get('/api/users/me/wishlist', requireAuth, user);
app.put('/api/users/me/wishlist/:productId', requireAuth, user);
app.delete('/api/users/me/wishlist/:productId', requireAuth, user);

// CQRS split at the edge: reads -> Orders, writes -> Order.
app.get('/api/orders', requireAuth, orders);
app.get('/api/orders/:id', requireAuth, orders);
app.post('/api/orders', requireAuth, order);
app.patch('/api/orders/:id/status', requireAuth, order);

// Admin: role checked HERE, from the signed token.
app.post('/api/admin/products/:id/restock', requireAdmin, product);
app.get('/api/admin/orders', requireAdmin, orders);
app.get('/api/admin/stats', requireAdmin, orders);
app.post('/api/admin/orders/:id/status', requireAdmin, order);
app.post('/api/admin/orders/:id/refund', requireAdmin, order);

// Customer-facing status badge (see ./status.js). Features only, no internals.
app.get('/api/status', async (req, res) => {
  res.set('cache-control', 'no-store');
  res.json(await status.get());
});

start();
