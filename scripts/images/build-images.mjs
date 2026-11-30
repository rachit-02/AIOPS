#!/usr/bin/env node
/**
 * Arbor image pipeline - local and offline.
 *
 *   cd scripts/images && npm install && npm run build
 *
 * IN   services/frontend/assets/raw/<sku>.jpg|jpeg|png|webp       main photo
 *      services/frontend/assets/raw/<sku>-2.jpg, <sku>-3.jpg ...   extra gallery shots (optional)
 *      services/frontend/assets/raw/focal.json (optional)         {"<file name>": {"x": 0.5, "y": 0.4}}
 * OUT  services/frontend/public/images/photos/<name>-<w>.webp + .jpg   at 320/640/960 px (never upscaled)
 *      services/frontend/public/images/manifest.json                   what exists, + a tiny blurred placeholder
 *
 * Every output is a SQUARE crop around the focal point (default: centre), so
 * cards never change size when a photo arrives (no layout shift). Metadata
 * (EXIF, GPS, camera serials) is stripped - sharp drops it unless asked to keep it.
 *
 * Products without a photo keep their SVG illustration: the storefront reads
 * the manifest and falls back per product, so nothing ever looks broken.
 */
import { readdirSync, readFileSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

export const WIDTHS = [320, 640, 960];
const RAW_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(HERE, '..', '..', 'services', 'frontend');

/** Square crop box of side min(w,h) centred on the focal point, kept inside the image. */
export function squareCrop(width, height, focal = { x: 0.5, y: 0.5 }) {
  const side = Math.min(width, height);
  const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
  return {
    left: clamp(focal.x * width - side / 2, width - side),
    top: clamp(focal.y * height - side / 2, height - side),
    width: side,
    height: side,
  };
}

/** "tote-2.jpg" -> { sku: "tote", name: "tote-2", index: 2 }; junk -> null. */
export function parseRawName(file) {
  const ext = extname(file).toLowerCase();
  if (!RAW_EXT.has(ext)) return null;
  const m = /^([a-z0-9]+)(?:-(\d+))?$/.exec(basename(file, extname(file)).toLowerCase());
  if (!m) return null;
  return { sku: m[1], name: m[2] ? `${m[1]}-${m[2]}` : m[1], index: m[2] ? Number(m[2]) : 1 };
}

export async function buildImages({ rawDir = join(FRONTEND, 'assets', 'raw'), outDir = join(FRONTEND, 'public', 'images'), log = console.log } = {}) {
  const photosDir = join(outDir, 'photos');
  const focal = existsSync(join(rawDir, 'focal.json')) ? JSON.parse(readFileSync(join(rawDir, 'focal.json'), 'utf8')) : {};
  const files = existsSync(rawDir) ? readdirSync(rawDir).map((f) => ({ f, p: parseRawName(f) })).filter((x) => x.p) : [];
  rmSync(photosDir, { recursive: true, force: true });
  mkdirSync(photosDir, { recursive: true });

  const images = {};
  const warnings = [];
  for (const { f, p } of files.sort((a, b) => a.p.sku.localeCompare(b.p.sku) || a.p.index - b.p.index)) {
    const src = sharp(join(rawDir, f)).rotate(); // honour EXIF orientation, then drop the EXIF
    const meta = await src.metadata();
    const box = squareCrop(meta.width, meta.height, focal[f] ?? focal[p.name] ?? undefined);
    if (box.width < WIDTHS[0]) {
      warnings.push(`${f}: only ${box.width}px square - needs at least ${WIDTHS[0]}px, skipped`);
      continue;
    }
    const widths = WIDTHS.filter((w) => w <= box.width);
    for (const w of widths) {
      const base = sharp(join(rawDir, f)).rotate().extract(box).resize(w, w);
      await base.clone().webp({ quality: 78 }).toFile(join(photosDir, `${p.name}-${w}.webp`));
      await base.clone().jpeg({ quality: 80, mozjpeg: true }).toFile(join(photosDir, `${p.name}-${w}.jpg`));
    }
    // ~200-byte blurred preview, inlined in the manifest and shown while the real one loads.
    const lqip = await sharp(join(rawDir, f)).rotate().extract(box).resize(16, 16).blur(1).webp({ quality: 40 }).toBuffer();
    const entry = (images[p.sku] ??= { widths, lqip: null, gallery: [] });
    if (p.index === 1) {
      entry.widths = widths;
      entry.lqip = `data:image/webp;base64,${lqip.toString('base64')}`;
    }
    entry.gallery.push({ name: p.name, widths });
  }
  // A gallery with extra shots but no main photo would have nothing to show on the card.
  for (const [sku, e] of Object.entries(images)) {
    if (!e.lqip) {
      warnings.push(`${sku}: extra shots but no main ${sku}.jpg - ignored`);
      delete images[sku];
    }
  }
  const manifest = { version: 1, generated_at: new Date().toISOString(), widths: WIDTHS, images };
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
  log(`photos for ${Object.keys(images).length} product(s); ${warnings.length} warning(s)`);
  for (const w of warnings) log(`  warning: ${w}`);
  return { manifest, warnings };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await buildImages();
}
