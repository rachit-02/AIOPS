# Image credits

> **Currently switched OFF** (demo decision, 2026-12-02): every product shows
> its illustration. The processed photos below ship in the image; to show them,
> set `ARBOR_PHOTOS` to `"on"` in `infra/k8s/base/frontend/deployment.yaml`
> and push (infra-only - ArgoCD rolls the frontend, no CI build).

Every photo in `services/frontend/public/images/photos/` has a row here. The
raw originals (`services/frontend/assets/raw/`) are not committed - they are
large and can be re-downloaded from the source URLs below.

- **Pexels License**: free to use, attribution not required, no selling
  unaltered copies, no implying endorsement - <https://www.pexels.com/license/>
- **Unsplash License**: free to use, attribution not required, no selling
  unaltered copies, no compiling a competing service - <https://unsplash.com/license>

Processing for all: square crop (focal point in `assets/raw/focal.json` where
set), resized to 320/640/960 px WebP + JPEG, EXIF/metadata stripped, tiny
blurred placeholder - by `scripts/images/build-images.mjs`. Added 2026-12-02.

| File | Product | Photographer | Source | Licence | Notes |
|---|---|---|---|---|---|
| `shirt.jpg` (main) | Washed Linen Shirt | dayong tien | <https://www.pexels.com/photo/shirt-on-hanger-on-branch-22441291/> | Pexels License | focal y 0.33 |
| `shirt-2.jpg` | Washed Linen Shirt | dayong tien | <https://www.pexels.com/photo/shirt-on-hanger-on-branch-22441297/> | Pexels License | |
| `shirt-3.jpg` | Washed Linen Shirt | Pew Nguyen | <https://www.pexels.com/photo/white-shirts-on-the-hangers-17281873/> | Pexels License | |
| `socks.jpg` (main) | Organic Cotton Socks, 3-pack | Ron Lach | <https://www.pexels.com/photo/white-and-blue-towel-on-white-table-9594141/> | Pexels License | page titled "towel" - the photo is three pairs of socks with plain paper bands |
| `socks-2.jpg` | Organic Cotton Socks, 3-pack | Ron Lach | <https://www.pexels.com/photo/person-holding-brown-cardboard-box-9594146/> | Pexels License | socks in a plain box, hands only |
| `socks-3.jpg` | Organic Cotton Socks, 3-pack | Ron Lach | <https://www.pexels.com/photo/white-and-blue-socks-on-white-table-9594142/> | Pexels License | |
| `socks-4.jpg` | Organic Cotton Socks, 3-pack | Ron Lach | <https://www.pexels.com/photo/socks-in-a-cardboard-box-packaging-9594145/> | Pexels License | |
| `notebook.jpg` (main) | Dot-Grid Notebook | Mira Fialkova (name as shown on Pexels) | <https://www.pexels.com/photo/35768599/> | Pexels License | grid, not dot-grid |
| `notebook-2.jpg` | Dot-Grid Notebook | SplitShire | <https://www.pexels.com/photo/1579/> | Pexels License | |
| `peacoat.jpg` (main) | Wool Peacoat | **to confirm** (Unsplash CDN link only) | <https://images.unsplash.com/photo-1640537055983-0db477195e5d> | Unsplash License | cropped from the bottom (focal y 1.0) so the coat, not the face, fills the frame |
| `peacoat-2.jpg` | Wool Peacoat | **to confirm** (Unsplash CDN link only) | <https://images.unsplash.com/photo-1640349571203-9d9c97a46f2c> | Unsplash License | full-length; face visible but small |
| `sneakers.jpg` (main) | Canvas Sneakers | **to confirm** (Unsplash CDN link only) | <https://images.unsplash.com/photo-1781544817733-d03f8405ec54> | Unsplash License | black-and-white; no logo visible at full size |
| `pen.jpg` (main) | Fountain Pen | **to confirm** (Unsplash CDN link only) | <https://images.unsplash.com/photo-1471107340929-a87cd0f5b5f3> | Unsplash License | no engraving legible |
| `candle.jpg` (main) | Soy Wax Candle | **to confirm** (Unsplash CDN link only) | <https://images.unsplash.com/photo-1643122966676-29e8597257f7> | Unsplash License | blank labels |

**To confirm:** the `images.unsplash.com` links do not carry the photographer;
open each photo on unsplash.com (search by the image, or from where it was
found) and replace "to confirm" with the name and the `unsplash.com/photos/...`
page URL. Attribution is not legally required, but it is recorded on principle.

## Not used (checked by eye at full size)

| Source | Product | Why not used |
|---|---|---|
| <https://unsplash.com/photos/red-white-and-blue-textile-lfzlAyQOfBY>, <https://unsplash.com/photos/red-and-black-striped-textile-9dDJk8lvUwg>, <https://unsplash.com/photos/red-black-and-white-textile-pJ_x1KcqEyA> | Scarf | Unsplash **page** links answered with a bot-check page, not the image; not bypassed. Send the `images.unsplash.com/photo-...` links instead |
| <https://unsplash.com/photos/person-in-black-and-white-high-top-sneakers-JdrNTwF0l5s> | Sneakers | same (bot-check page) |
| <https://www.pexels.com/photo/fashionable-knit-beanies-display-in-minimalist-style-33258846/> | Beanie | brand name on the leather patches ("BARELYSEEN") |
| <https://www.pexels.com/photo/a-person-smiling-while-wearing-a-brown-beanie-10157834/> | Beanie | embossed brand patch, and a face |
| <https://images.unsplash.com/photo-1641997465126-c73cc4070337> | Sneakers | brand text on the shoe ("Pleasures") |
| <https://images.unsplash.com/photo-1531087131490-07836ca4341d> | Fountain Pen | brand engraved on the nib ("SHEAFFER ®") |
| <https://images.unsplash.com/photo-1632180807550-5a46d458b5a9> | Fountain Pen | branded ink-bottle label ("La Kaligrafica"); also a dip pen, not a fountain pen |
| <https://images.unsplash.com/photo-1603905179139-db12ab535ca9> | Soy Wax Candle | maker's emblem stamped on the cups |

## Original illustrations (no third-party content)

| Files | Made by | Licence |
|---|---|---|
| `images/<sku>.svg` (24), `hero.svg`, `cat-*.svg` (4), `favicon.svg` | Generated by `scripts/generate-product-art.mjs` from simple shapes - original, no copied artwork, no brands | Same as this repository |
