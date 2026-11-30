/**
 * Gateway auth middleware. Identity (x-user-id) and role come ONLY from a JWT
 * signed with JWT_SECRET; any client-supplied x-user-id / x-user-role header
 * is stripped before routing (see index.js).
 */
import jwt from 'jsonwebtoken';

export function createAuth(secret) {
  const verify = (req) => {
    const [scheme, token] = (req.headers.authorization || '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new Error('missing bearer token');
    return jwt.verify(token, secret);
  };

  function requireAuth(req, res, next) {
    try {
      req.headers['x-user-id'] = verify(req).sub;
      next();
    } catch (err) {
      res.locals.error = `auth_failed: ${err.message}`;
      res.status(401).json({ error: 'unauthorized' });
    }
  }

  /** Signed in or not; a bad token is simply ignored (public read routes). */
  function optionalAuth(req, res, next) {
    try {
      req.headers['x-user-id'] = verify(req).sub;
    } catch {
      /* anonymous */
    }
    next();
  }

  /** The role comes from the signed token only - never from a header or body. */
  function requireAdmin(req, res, next) {
    let claims;
    try {
      claims = verify(req);
    } catch (err) {
      res.locals.error = `auth_failed: ${err.message}`;
      return res.status(401).json({ error: 'unauthorized' });
    }
    if (claims.role !== 'admin') {
      res.locals.error = 'forbidden_not_admin';
      return res.status(403).json({ error: 'admin only' });
    }
    req.headers['x-user-id'] = claims.sub;
    req.headers['x-user-role'] = 'admin';
    next();
  }

  return { requireAuth, optionalAuth, requireAdmin };
}

/** Strip identity headers a client may have forged. Runs on every request. */
export function stripIdentityHeaders(req, res, next) {
  delete req.headers['x-user-id'];
  delete req.headers['x-user-role'];
  next();
}
