/**
 * Static file serving for Arbor, built for a fast first load:
 *
 *  - every text asset is compressed ONCE at startup (brotli + gzip) and the
 *    best one the browser accepts is sent, with Content-Length and an ETag;
 *  - app.js / styles.css / admin.js are referenced from index.html with a
 *    content hash (?v=<hash>), so they can be cached for a year as immutable -
 *    a new build changes the hash and therefore the URL;
 *  - index.html and manifest.json are `no-cache` (always revalidated, 304 when
 *    unchanged); images are cached for a day.
 *
 * No new dependency: node:zlib does the compression. The whole public/ folder
 * is ~200 KB (plus processed photos), so holding it in memory is cheap.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt']);
/** Referenced with a content hash from index.html / app.js: cacheable forever. */
export const VERSIONED = ['/app.js', '/styles.css', '/admin.js'];

const isImage = (p) => p.startsWith('/images/') && /\.(svg|webp|jpe?g|png)$/.test(p);
const hash = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 12);

function walk(dir, root = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, root, out);
    else out.push(`/${relative(root, p).split(sep).join('/')}`);
  }
  return out;
}

export function cacheControlFor(path, versioned) {
  if (versioned) return 'public, max-age=31536000, immutable';
  if (path.endsWith('.html') || path.endsWith('/manifest.json')) return 'no-cache';
  if (/\.(svg|webp|jpe?g|png|ico)$/.test(path)) return 'public, max-age=86400';
  return 'no-cache';
}

/** Pick the encoding: brotli, then gzip, then none. */
export function pickEncoding(acceptEncoding = '', entry) {
  const ae = String(acceptEncoding);
  if (entry.br && /\bbr\b/.test(ae)) return 'br';
  if (entry.gzip && /\bgzip\b/.test(ae)) return 'gzip';
  return null;
}

/**
 * Load public/ into memory. index.html gets ?v=<hash> on its asset URLs and a
 * tiny global with the admin bundle's version (for the lazy import).
 */
/**
 * ARBOR_PHOTOS=on shows real product photos where the pipeline produced them;
 * anything else (the default) keeps the illustrated SVG style for every
 * product. The photo files ship either way - the switch only decides which
 * manifest the storefront sees, so turning photos on is a one-line env change
 * in infra/k8s (applied by ArgoCD, no CI build).
 */
export const photosEnabled = (env = process.env) => String(env.ARBOR_PHOTOS ?? '').trim().toLowerCase() === 'on';

export function loadAssets(publicDir, { photos = false } = {}) {
  const raw = new Map();
  for (const path of walk(publicDir)) raw.set(path, readFileSync(join(publicDir, path.slice(1))));
  if (!photos && raw.has('/images/manifest.json')) {
    // Same shape, no photos: the storefront falls back to each product's SVG.
    const m = JSON.parse(raw.get('/images/manifest.json').toString('utf8'));
    raw.set('/images/manifest.json', Buffer.from(`${JSON.stringify({ ...m, images: {}, photos: 'off' })}\n`));
  }
  const versions = Object.fromEntries(VERSIONED.filter((p) => raw.has(p)).map((p) => [p, hash(raw.get(p))]));
  // One version for every image: any image change gives every image URL a new ?v=.
  const imagePaths = [...raw.keys()].filter(isImage).sort();
  if (imagePaths.length) versions['/images'] = hash(Buffer.concat(imagePaths.map((p) => Buffer.from(p + hash(raw.get(p))))));

  if (raw.has('/index.html')) {
    let html = raw.get('/index.html').toString('utf8');
    for (const [p, v] of Object.entries(versions)) html = html.replaceAll(`"${p}"`, `"${p}?v=${v}"`);
    // The hero (and any other image) referenced straight from the HTML.
    if (versions['/images']) html = html.replace(/"(\/images\/[^"?]+\.(?:svg|webp|jpe?g|png))"/g, `"$1?v=${versions['/images']}"`);
    html = html.replace('</head>', `<script>window.ARBOR_ASSETS=${JSON.stringify(versions)}</script></head>`);
    raw.set('/index.html', Buffer.from(html));
  }

  const assets = new Map();
  for (const [path, body] of raw) {
    const ext = extname(path).toLowerCase();
    const entry = { body, type: TYPES[ext] ?? 'application/octet-stream', etag: `"${hash(body)}"` };
    if (COMPRESSIBLE.has(ext) && body.length > 512) {
      const br = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });
      const gz = gzipSync(body, { level: 9 });
      if (br.length < body.length) entry.br = br;
      if (gz.length < body.length) entry.gzip = gz;
    }
    assets.set(path, entry);
  }
  return { assets, versions };
}

export function staticMiddleware(publicDir, { photos = photosEnabled() } = {}) {
  const { assets, versions } = loadAssets(publicDir, { photos });
  const handler = (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let path;
    try {
      path = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    if (path.endsWith('/')) path += 'index.html';
    const entry = assets.get(path);
    if (!entry) return next();

    const versioned = (VERSIONED.includes(path) && req.query.v === versions[path])
      || (isImage(path) && req.query.v !== undefined && req.query.v === versions['/images']);
    res.setHeader('Cache-Control', cacheControlFor(path, versioned));
    res.setHeader('ETag', entry.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.headers['if-none-match'] === entry.etag) return res.status(304).end();

    const enc = pickEncoding(req.headers['accept-encoding'], entry);
    const body = enc ? entry[enc] : entry.body;
    res.setHeader('Content-Type', entry.type);
    if (enc) res.setHeader('Content-Encoding', enc);
    res.setHeader('Content-Length', body.length);
    return req.method === 'HEAD' ? res.end() : res.end(body);
  };
  handler.versions = versions;
  handler.assets = assets;
  return handler;
}
