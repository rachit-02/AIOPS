// Unit tests for the static server (no stack needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { brotliDecompressSync } from 'node:zlib';
import { staticMiddleware, cacheControlFor, pickEncoding } from '../src/static.js';

function site() {
  const dir = mkdtempSync(join(tmpdir(), 'arbor-static-'));
  mkdirSync(join(dir, 'images'));
  writeFileSync(join(dir, 'index.html'), '<html><head><link rel="stylesheet" href="/styles.css" /></head><body><script src="/app.js" type="module"></script></body></html>');
  writeFileSync(join(dir, 'app.js'), `console.log(${JSON.stringify('x'.repeat(4000))});`);
  writeFileSync(join(dir, 'styles.css'), `body{color:red}${' '.repeat(2000)}`);
  writeFileSync(join(dir, 'images', 'mug.svg'), `<svg>${'<g/>'.repeat(300)}</svg>`);
  return dir;
}

function call(mw, path, headers = {}, query = {}) {
  const out = { status: 200, headers: {}, body: null, nexted: false };
  const res = {
    setHeader: (k, v) => { out.headers[k.toLowerCase()] = v; },
    status(c) { out.status = c; return this; },
    end(b) { out.body = b ?? null; },
  };
  mw({ method: 'GET', path, headers, query }, res, () => { out.nexted = true; });
  return out;
}

test('index.html gets content-hashed asset URLs and is never cached stale', () => {
  const mw = staticMiddleware(site());
  const r = call(mw, '/');
  const html = r.body.toString();
  assert.match(html, /href="\/styles\.css\?v=[0-9a-f]{12}"/);
  assert.match(html, /src="\/app\.js\?v=[0-9a-f]{12}"/);
  assert.match(html, /window\.ARBOR_ASSETS=/);
  assert.equal(r.headers['cache-control'], 'no-cache');
});

test('versioned asset: immutable for a year; wrong or missing version: revalidate', () => {
  const mw = staticMiddleware(site());
  const v = mw.versions['/app.js'];
  assert.equal(call(mw, '/app.js', {}, { v }).headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(call(mw, '/app.js', {}, { v: 'stale' }).headers['cache-control'], 'no-cache');
  assert.equal(call(mw, '/app.js').headers['cache-control'], 'no-cache');
});

test('brotli preferred, gzip next, identity otherwise; body really is compressed', () => {
  const mw = staticMiddleware(site());
  const br = call(mw, '/app.js', { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.ok(br.body.length < 200);
  assert.match(brotliDecompressSync(br.body).toString(), /^console\.log/);
  assert.equal(call(mw, '/app.js', { 'accept-encoding': 'gzip' }).headers['content-encoding'], 'gzip');
  const plain = call(mw, '/app.js');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.headers['content-length'], plain.body.length);
  assert.equal(plain.headers.vary, 'Accept-Encoding');
});

test('ETag round trip gives 304; unknown paths and ../ fall through to the 404 handler', () => {
  const mw = staticMiddleware(site());
  const first = call(mw, '/images/mug.svg');
  assert.equal(first.headers['cache-control'], 'public, max-age=86400');
  assert.equal(call(mw, '/images/mug.svg', { 'if-none-match': first.headers.etag }).status, 304);
  assert.equal(call(mw, '/nope.js').nexted, true);
  assert.equal(call(mw, '/../package.json').nexted, true);
});

test('helpers', () => {
  assert.equal(cacheControlFor('/images/manifest.json', false), 'no-cache');
  assert.equal(pickEncoding('br', { gzip: Buffer.alloc(1) }), null);
});

test('images: one content version for all of them; versioned image URLs are immutable, bare ones cached a day', () => {
  const mw = staticMiddleware(site());
  const v = mw.versions['/images'];
  assert.match(v, /^[0-9a-f]{12}$/);
  assert.equal(call(mw, '/images/mug.svg', {}, { v }).headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(call(mw, '/images/mug.svg', {}, { v: 'old' }).headers['cache-control'], 'public, max-age=86400');
  assert.match(call(mw, '/').body.toString(), /ARBOR_ASSETS=.*"\/images":"[0-9a-f]{12}"/);
});

test('photos switch: off by default (illustrations), ARBOR_PHOTOS=on serves the real manifest', async () => {
  const { photosEnabled } = await import('../src/static.js');
  const dir = site();
  writeFileSync(join(dir, 'images', 'manifest.json'), JSON.stringify({ version: 1, images: { mug: { widths: [320], gallery: [] } } }));
  const off = JSON.parse(call(staticMiddleware(dir), '/images/manifest.json').body.toString());
  assert.deepEqual(off.images, {});
  assert.equal(off.photos, 'off');
  const on = JSON.parse(call(staticMiddleware(dir, { photos: true }), '/images/manifest.json').body.toString());
  assert.deepEqual(Object.keys(on.images), ['mug']);
  for (const v of [undefined, '', 'false', 'yes', '1']) assert.equal(photosEnabled({ ARBOR_PHOTOS: v }), false, String(v));
  assert.equal(photosEnabled({ ARBOR_PHOTOS: ' ON ' }), true);
});
