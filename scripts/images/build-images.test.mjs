import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { squareCrop, parseRawName, buildImages } from './build-images.mjs';

test('square crop: centred by default, follows the focal point, never leaves the image', () => {
  assert.deepEqual(squareCrop(1600, 1000), { left: 300, top: 0, width: 1000, height: 1000 });
  assert.deepEqual(squareCrop(1600, 1000, { x: 0, y: 0.5 }), { left: 0, top: 0, width: 1000, height: 1000 });
  assert.deepEqual(squareCrop(1600, 1000, { x: 1, y: 0.5 }), { left: 600, top: 0, width: 1000, height: 1000 });
  assert.deepEqual(squareCrop(800, 1200, { x: 0.5, y: 0.3 }), { left: 0, top: 0, width: 800, height: 800 });
  assert.deepEqual(squareCrop(800, 1200, { x: 0.5, y: 0.9 }), { left: 0, top: 400, width: 800, height: 800 });
});

test('raw names: <sku>.ext is the main photo, <sku>-N extra shots, anything else ignored', () => {
  assert.deepEqual(parseRawName('Tote.JPG'), { sku: 'tote', name: 'tote', index: 1 });
  assert.deepEqual(parseRawName('tote-2.webp'), { sku: 'tote', name: 'tote-2', index: 2 });
  assert.equal(parseRawName('focal.json'), null);
  assert.equal(parseRawName('my photo.jpg'), null);
});

test('pipeline end to end: square WebP + JPEG per width, metadata stripped, manifest with placeholder', async () => {
  const raw = mkdtempSync(join(tmpdir(), 'arbor-raw-'));
  const out = mkdtempSync(join(tmpdir(), 'arbor-out-'));
  // A synthetic 1200x800 "photo" WITH EXIF, plus an extra shot and a too-small one.
  const photo = (w, h, color) => sharp({ create: { width: w, height: h, channels: 3, background: color } });
  await photo(1200, 800, '#c4693d').withMetadata({ exif: { IFD0: { Copyright: 'secret-camera-owner' } } }).jpeg().toFile(join(raw, 'mug.jpg'));
  await photo(700, 700, '#3e6650').png().toFile(join(raw, 'mug-2.png'));
  await photo(200, 200, '#000').jpeg().toFile(join(raw, 'pen.jpg'));
  writeFileSync(join(raw, 'focal.json'), JSON.stringify({ 'mug.jpg': { x: 0.3, y: 0.5 } }));

  const { manifest, warnings } = await buildImages({ rawDir: raw, outDir: out, log: () => {} });
  assert.deepEqual(Object.keys(manifest.images), ['mug']);
  assert.deepEqual(manifest.images.mug.widths, [320, 640]); // 800 px source: no 960 (never upscaled)
  assert.deepEqual(manifest.images.mug.gallery.map((g) => g.name), ['mug', 'mug-2']);
  assert.match(manifest.images.mug.lqip, /^data:image\/webp;base64,/);
  assert.ok(manifest.images.mug.lqip.length < 600, 'placeholder stays tiny');
  assert.match(warnings.join(), /pen\.jpg: only 200px/);

  const files = readdirSync(join(out, 'photos')).sort();
  assert.deepEqual(files, ['mug-2-320.jpg', 'mug-2-320.webp', 'mug-2-640.jpg', 'mug-2-640.webp', 'mug-320.jpg', 'mug-320.webp', 'mug-640.jpg', 'mug-640.webp']);
  for (const f of files) {
    const m = await sharp(join(out, 'photos', f)).metadata();
    assert.equal(m.width, m.height, `${f} is square`);
    assert.equal(m.exif, undefined, `${f} has no EXIF`);
  }
  assert.doesNotMatch(readFileSync(join(out, 'photos', 'mug-640.jpg')).toString('latin1'), /secret-camera-owner/);
});
