# Arbor product photo shot list

Until a product has a real photo, Arbor shows its original SVG illustration
(`services/frontend/public/images/<sku>.svg`), so nothing ever looks broken. Add
photos one at a time; each one replaces its illustration automatically.

## How to add a photo

1. Find a photo on **Pexels** (pexels.com) or **Unsplash** (unsplash.com) with
   the search term below. Both licences allow free commercial use without
   attribution, but **record the photographer and URL anyway** in
   [CREDITS.md](CREDITS.md) - it is good practice and the panel may ask.
2. Download the **largest** size. Save it as
   `services/frontend/assets/raw/<file>` using the exact file name below.
3. Optional: if the product is not in the middle, add its position to
   `services/frontend/assets/raw/focal.json`, e.g. `{ "tote.jpg": { "x": 0.45, "y": 0.6 } }`
   (0,0 = top-left, 1,1 = bottom-right).
4. Run `cd scripts/images && npm install && npm run build`.
5. Check it locally, then commit the files in `public/images/photos/`,
   `public/images/manifest.json` and the CREDITS.md line. That is a
   `services/**` change, so it goes out with the next CI build - **never during
   the demo**.

## House style (so 24 photos from different people look like one shop)

- **One product, alone**, filling about 60-70% of the frame, roughly centred.
- **Plain, light background**: off-white, light grey, beige, pale wood. No busy
  scenes, no text.
- **Soft daylight**, no harsh flash or coloured light. Slight shadow is fine.
- **No logos, no brand names, no faces, no hands with rings/tattoos** (people
  are identifiable; brands imply endorsement).
- Square or landscape; the pipeline crops a square around the focal point.
- Similar warmth across the set: if one is very blue or very yellow, pick another.
- Extra gallery shots (`<sku>-2.jpg`, `-3.jpg`): a detail close-up (texture,
  stitching) and the product in use - still no faces.

## The list

| # | File | Product | Category | Search term (Pexels / Unsplash) | Framing advice |
|---|---|---|---|---|---|
| 1 | `tote.jpg` | Canvas Field Tote | accessories | "canvas tote bag white background" | Bag standing, handles up, front-on |
| 2 | `mug.jpg` | Ceramic Mug, pair | home | "two ceramic mugs minimal" | Two mugs side by side, handles facing out |
| 3 | `scarf.jpg` | Merino Wool Scarf | apparel | "folded wool scarf flat lay" | Folded or loosely draped, flat lay from above |
| 4 | `shirt.jpg` | Washed Linen Shirt | apparel | "linen shirt flat lay neutral" | Flat lay or on a hanger, buttoned, no model |
| 5 | `belt.jpg` | Saddle Leather Belt | accessories | "brown leather belt coiled" | Coiled belt, buckle visible, top-down |
| 6 | `beanie.jpg` | Ribbed Knit Beanie | apparel | "knit beanie product photo" | Beanie upright or flat, ribbing visible |
| 7 | `candle.jpg` | Soy Wax Candle | home | "soy candle jar minimal" | Jar candle, lit or unlit, plain label (no brand) |
| 8 | `notebook.jpg` | Dot-Grid Notebook | stationery | "dot grid notebook closed" | Closed notebook at a slight angle; optional open shot as `notebook-2` |
| 9 | `plant.jpg` | Terracotta Plant Pot | home | "terracotta pot plant white background" | Pot with a small green plant, eye level |
| 10 | `sunglasses.jpg` | Acetate Sunglasses | accessories | "tortoiseshell sunglasses flat lay" | Folded, lenses facing camera, no reflections of people |
| 11 | `socks.jpg` | Organic Cotton Socks, 3-pack | apparel | "cotton socks flat lay three" | Three pairs fanned out, plain colours |
| 12 | `bookend.jpg` | Brass Bookends | home | "brass bookends books" | Bookends holding 3-4 plain books (no readable titles) |
| 13 | `backpack.jpg` | Waxed Canvas Backpack | accessories | "waxed canvas backpack" | Front-on, standing, straps tidy |
| 14 | `throwblanket.jpg` | Wool Throw Blanket | home | "wool throw blanket folded" | Folded on a plain surface or chair edge |
| 15 | `napkins.jpg` | Linen Napkins, set of 4 | home | "linen napkins stack" | Neat stack or fanned, top-down |
| 16 | `apron.jpg` | Canvas Utility Apron | apparel | "canvas apron hanging" | Hanging flat on a plain wall, no person |
| 17 | `peacoat.jpg` | Wool Peacoat | apparel | "wool coat on hanger" | On a hanger against a plain wall |
| 18 | `towels.jpg` | Cotton Bath Towels, set of 2 | home | "folded bath towels white background" | Two folded towels stacked |
| 19 | `cardholder.jpg` | Leather Card Holder | accessories | "leather card holder minimal" | Card holder alone, cards blank or absent |
| 20 | `pen.jpg` | Fountain Pen | stationery | "fountain pen on paper" | Pen diagonal on plain paper, nib visible, no handwriting |
| 21 | `placemats.jpg` | Woven Placemats, set of 4 | home | "woven placemats table" | Placemats stacked or laid out, top-down |
| 22 | `sneakers.jpg` | Canvas Sneakers | apparel | "white canvas sneakers no logo" | Pair at an angle; **check there is no visible logo** |
| 23 | `campmug.jpg` | Enamel Camp Mug | home | "enamel camping mug" | Single mug, handle to the side |
| 24 | `passport.jpg` | Leather Passport Holder | accessories | "leather passport cover" | Closed holder, front-on, **no real passport data** visible |

Site banner (optional, not processed by the pipeline): the hero and category
tiles are original SVG illustrations (`hero.svg`, `cat-*.svg`) generated by
`scripts/generate-product-art.mjs` in the same style as the product art.
