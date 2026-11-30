# Raw product photos (not shipped)

Drop original photos here, named by SKU, then run the pipeline:

```
cd scripts/images && npm install && npm run build
```

- `<sku>.jpg` (or .jpeg / .png / .webp) - the main photo, e.g. `tote.jpg`
- `<sku>-2.jpg`, `<sku>-3.jpg` - optional extra shots for the product page gallery
- `focal.json` (optional) - where to centre the square crop, as fractions:
  `{ "tote.jpg": { "x": 0.5, "y": 0.4 } }`

At least 960 px on the short side is best (smaller still works down to 320 px).
The full list of SKUs, search terms and framing advice is in
[docs/images/shot-list.md](../../../../docs/images/shot-list.md); record every
photo's source and licence in [docs/images/CREDITS.md](../../../../docs/images/CREDITS.md).

This folder is NOT copied into the container image - only the processed files in
`public/images/photos/` and `public/images/manifest.json` are.
