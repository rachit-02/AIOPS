#!/usr/bin/env node
/**
 * Generates the Arbor storefront's 24 product illustrations as SVG files in
 * services/frontend/public/images/<sku>.svg.
 *
 *   node scripts/generate-product-art.mjs
 *
 * Original flat-vector art drawn here from simple shapes - no copied artwork,
 * no logos or brands. One consistent style: a category-tinted background, a
 * soft floor shadow, a shared warm palette and a uniform dark outline, so the
 * catalogue reads as one set. Re-run after editing a drawing.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'services', 'frontend', 'public', 'images');

const C = {
  ink: '#2b2420', canvas: '#d6c09c', canvasDk: '#b49a72', leather: '#8a5a2e', leatherDk: '#6a431f',
  wool: '#a3433b', woolDk: '#7f3029', linen: '#ece4d2', linenDk: '#cfc4ab', navy: '#2f3e5c', navyDk: '#222d44',
  forest: '#3e6650', forestDk: '#2d4c3b', terracotta: '#c4693d', terracottaDk: '#9c5230', brass: '#c9a227',
  brassDk: '#9e7f1c', cream: '#f7f2e8', white: '#fbfaf6', mustard: '#d8a63d', sage: '#9db49a', plum: '#7a2e3b',
  grey: '#8b8b86', greyDk: '#5f5f5b', sky: '#9fb8c8', enamel: '#e9e6df',
};
const BG = { apparel: '#efe3d6', accessories: '#e7e1d5', home: '#e2ebe3', stationery: '#e4e3ee' };
const S = `stroke="${C.ink}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"`;
const T = `stroke="${C.ink}" stroke-width="3.5" stroke-linecap="round" fill="none"`;

const frame = (cat, title, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" role="img" aria-label="${title}">
<title>${title}</title>
<rect width="400" height="400" fill="${BG[cat]}"/>
<circle cx="330" cy="70" r="90" fill="#ffffff" opacity="0.28"/>
<ellipse cx="200" cy="338" rx="130" ry="16" fill="${C.ink}" opacity="0.12"/>
${body}
</svg>
`;

const ART = {
  tote: ['accessories', 'Canvas field tote', `
<path d="M150 140 C150 80 250 80 250 140" fill="none" stroke="${C.leather}" stroke-width="14" stroke-linecap="round"/>
<path d="M150 140 C150 80 250 80 250 140" ${T}/>
<path d="M110 140 H290 L276 330 H124 Z" fill="${C.canvas}" ${S}/>
<path d="M118 200 H282" stroke="${C.canvasDk}" stroke-width="6"/>
<rect x="170" y="230" width="60" height="44" rx="4" fill="${C.cream}" ${S}/>
<path d="M182 250 H218" ${T}/>`],

  mug: ['home', 'Two ceramic mugs', `
<g transform="translate(-55 10)"><path d="M140 150 H240 V300 Q240 325 215 325 H165 Q140 325 140 300 Z" fill="${C.sage}" ${S}/>
<path d="M240 185 Q285 185 285 225 Q285 265 240 262" fill="none" ${T} stroke-width="5"/>
<ellipse cx="190" cy="150" rx="50" ry="10" fill="#7f9a7c" ${S}/></g>
<g transform="translate(75 25)"><path d="M140 150 H240 V300 Q240 325 215 325 H165 Q140 325 140 300 Z" fill="${C.cream}" ${S}/>
<path d="M240 185 Q285 185 285 225 Q285 265 240 262" fill="none" ${T} stroke-width="5"/>
<ellipse cx="190" cy="150" rx="50" ry="10" fill="${C.linenDk}" ${S}/></g>`],

  scarf: ['apparel', 'Merino wool scarf', `
<path d="M120 90 Q200 60 280 90 Q300 160 250 190 L265 330 H215 L205 200 Q170 205 150 190 Z" fill="${C.wool}" ${S}/>
<path d="M150 120 Q200 100 250 120 M148 150 Q200 132 255 150" stroke="${C.woolDk}" stroke-width="7" fill="none"/>
<path d="M220 330 V352 M235 330 V354 M250 330 V352" ${T}/>
<path d="M215 245 H262 M218 285 H264" stroke="${C.woolDk}" stroke-width="6"/>`],

  shirt: ['apparel', 'Washed linen shirt', `
<path d="M150 90 L105 120 L80 200 L120 215 L135 180 V330 H265 V180 L280 215 L320 200 L295 120 L250 90 Q200 115 150 90 Z" fill="${C.linen}" ${S}/>
<path d="M175 92 L200 130 L225 92" fill="${C.linenDk}" ${S}/>
<path d="M200 130 V330" ${T}/>
<circle cx="200" cy="170" r="4" fill="${C.ink}"/><circle cx="200" cy="215" r="4" fill="${C.ink}"/><circle cx="200" cy="260" r="4" fill="${C.ink}"/>
<rect x="222" y="165" width="34" height="34" rx="3" fill="none" ${T}/>`],

  belt: ['accessories', 'Saddle leather belt', `
<path d="M60 210 Q200 150 340 210" fill="none" stroke="${C.leather}" stroke-width="46" stroke-linecap="round"/>
<path d="M60 210 Q200 150 340 210" fill="none" stroke="${C.leatherDk}" stroke-width="2" stroke-dasharray="8 8" transform="translate(0 -14)"/>
<path d="M60 210 Q200 150 340 210" fill="none" stroke="${C.leatherDk}" stroke-width="2" stroke-dasharray="8 8" transform="translate(0 14)"/>
<rect x="160" y="150" width="80" height="62" rx="10" fill="none" stroke="${C.brass}" stroke-width="12"/>
<rect x="160" y="150" width="80" height="62" rx="10" fill="none" ${T}/>
<path d="M200 156 V206" stroke="${C.brassDk}" stroke-width="8" stroke-linecap="round"/>`],

  beanie: ['apparel', 'Ribbed knit beanie', `
<path d="M100 270 Q100 120 200 110 Q300 120 300 270 Z" fill="${C.mustard}" ${S}/>
<rect x="88" y="255" width="224" height="60" rx="14" fill="#c4922f" ${S}/>
<path d="M120 262 V308 M150 262 V308 M180 262 V308 M210 262 V308 M240 262 V308 M270 262 V308" stroke="#a87b24" stroke-width="5"/>
<circle cx="200" cy="100" r="26" fill="${C.cream}" ${S}/>`],

  candle: ['home', 'Soy wax candle', `
<path d="M200 105 Q222 135 200 160 Q178 135 200 105 Z" fill="${C.mustard}" ${S}/>
<path d="M200 160 V180" ${T}/>
<rect x="130" y="180" width="140" height="150" rx="14" fill="#8fa6a0" ${S}/>
<ellipse cx="200" cy="182" rx="70" ry="10" fill="${C.cream}" ${S}/>
<rect x="150" y="230" width="100" height="54" rx="4" fill="${C.cream}" ${S}/>
<path d="M168 250 H232 M176 266 H224" ${T}/>`],

  notebook: ['stationery', 'Dot-grid notebook', `
<rect x="120" y="80" width="180" height="250" rx="10" fill="${C.navy}" ${S}/>
<rect x="104" y="80" width="30" height="250" rx="8" fill="${C.navyDk}" ${S}/>
<rect x="255" y="80" width="14" height="250" fill="${C.wool}" stroke="${C.ink}" stroke-width="3"/>
<g fill="${C.cream}" opacity="0.65">${Array.from({ length: 5 }, (_, r) => Array.from({ length: 4 }, (_, c) => `<circle cx="${160 + c * 24}" cy="${130 + r * 30}" r="3"/>`).join('')).join('')}</g>
<path d="M269 330 V360 L262 352 L255 360 V330" fill="${C.wool}" ${S}/>`],

  plant: ['home', 'Terracotta plant pot', `
<path d="M200 230 Q160 170 120 160 Q150 210 200 230 Z" fill="${C.forest}" ${S}/>
<path d="M200 230 Q240 150 290 140 Q260 210 200 230 Z" fill="${C.forest}" ${S}/>
<path d="M200 235 Q190 150 205 90 Q230 160 200 235 Z" fill="#4f7d63" ${S}/>
<path d="M135 225 H265 L250 330 H150 Z" fill="${C.terracotta}" ${S}/>
<rect x="125" y="215" width="150" height="30" rx="6" fill="${C.terracottaDk}" ${S}/>`],

  sunglasses: ['accessories', 'Acetate sunglasses', `
<path d="M80 170 H320" stroke="${C.ink}" stroke-width="10" stroke-linecap="round"/>
<path d="M88 165 Q90 250 145 250 Q190 250 190 190 V170 H88 Z" fill="#3a2f2b" ${S}/>
<path d="M210 170 V190 Q210 250 255 250 Q310 250 312 165 Z" fill="#3a2f2b" ${S}/>
<path d="M110 190 Q120 180 140 185" stroke="#ffffff" stroke-width="6" opacity="0.5" fill="none" stroke-linecap="round"/>
<path d="M232 190 Q242 180 262 185" stroke="#ffffff" stroke-width="6" opacity="0.5" fill="none" stroke-linecap="round"/>
<path d="M88 170 L60 160 M312 170 L340 160" ${T} stroke-width="6"/>`],

  socks: ['apparel', 'Organic cotton socks, three pairs', `
${[[95, C.sage], [165, C.mustard], [235, C.wool]].map(([x, col]) => `
<path d="M${x} 100 H${x + 60} V250 Q${x + 60} 270 ${x + 80} 280 Q${x + 95} 300 ${x + 75} 322 Q${x + 40} 335 ${x + 5} 300 Q${x - 5} 285 ${x} 260 Z" fill="${col}" ${S}/>
<rect x="${x}" y="100" width="60" height="26" fill="${C.cream}" ${S}/>`).join('')}`],

  bookend: ['home', 'Brass bookends', `
<path d="M80 320 H150 V170 H125 V300 H80 Z" fill="${C.brass}" ${S}/>
<path d="M320 320 H250 V170 H275 V300 H320 Z" fill="${C.brass}" ${S}/>
<rect x="150" y="150" width="30" height="170" fill="${C.wool}" ${S}/>
<rect x="180" y="135" width="36" height="185" fill="${C.navy}" ${S}/>
<rect x="216" y="160" width="34" height="160" fill="${C.forest}" ${S}/>
<path d="M156 180 H174 M186 165 H210 M222 190 H244" stroke="${C.cream}" stroke-width="5"/>`],

  backpack: ['accessories', 'Waxed canvas backpack', `
<path d="M170 100 Q200 70 230 100" fill="none" stroke="${C.leather}" stroke-width="12" stroke-linecap="round"/>
<path d="M120 130 Q120 100 150 100 H250 Q280 100 280 130 V315 Q280 330 265 330 H135 Q120 330 120 315 Z" fill="#6f7a4f" ${S}/>
<path d="M120 170 Q200 205 280 170 V130 Q280 100 250 100 H150 Q120 100 120 130 Z" fill="#5d6742" ${S}/>
<rect x="150" y="235" width="100" height="70" rx="8" fill="#5d6742" ${S}/>
<path d="M175 190 V230 M225 190 V230" stroke="${C.leather}" stroke-width="10" stroke-linecap="round"/>
<rect x="168" y="222" width="14" height="14" fill="${C.brass}" stroke="${C.ink}" stroke-width="3"/><rect x="218" y="222" width="14" height="14" fill="${C.brass}" stroke="${C.ink}" stroke-width="3"/>`],

  throwblanket: ['home', 'Wool throw blanket, folded', `
<rect x="90" y="150" width="220" height="70" rx="12" fill="${C.wool}" ${S}/>
<rect x="100" y="210" width="210" height="60" rx="12" fill="${C.cream}" ${S}/>
<rect x="85" y="260" width="230" height="64" rx="12" fill="${C.wool}" ${S}/>
<path d="M90 185 H310 M85 292 H315" stroke="${C.cream}" stroke-width="6"/>
<path d="M150 150 V220 M250 150 V220 M150 260 V324 M250 260 V324" stroke="${C.woolDk}" stroke-width="4"/>
<path d="M310 280 H330 M310 292 H332 M310 304 H330" ${T}/>`],

  napkins: ['home', 'Linen napkins, set of four', `
${[0, 1, 2, 3].map((i) => `<rect x="${110 + i * 12}" y="${140 + i * 30}" width="170" height="70" rx="6" fill="${[C.linen, C.sage, C.linen, C.terracotta][i]}" ${S}/>`).join('')}
<path d="M160 330 V250" stroke="${C.mustard}" stroke-width="12" stroke-linecap="round"/>
<circle cx="160" cy="245" r="16" fill="none" stroke="${C.mustard}" stroke-width="10"/>`],

  apron: ['apparel', 'Canvas utility apron', `
<path d="M165 80 H235 V140 L300 150 L280 330 H120 L100 150 L165 140 Z" fill="${C.canvas}" ${S}/>
<path d="M165 80 Q130 60 120 110 M235 80 Q270 60 280 110" ${T} stroke="${C.leather}" stroke-width="8"/>
<rect x="140" y="215" width="120" height="70" rx="6" fill="${C.canvasDk}" ${S}/>
<path d="M200 215 V285" ${T}/>
<path d="M180 100 H220" ${T}/>`],

  peacoat: ['apparel', 'Wool peacoat', `
<path d="M150 85 L95 115 L75 330 H325 L305 115 L250 85 L200 120 Z" fill="${C.navy}" ${S}/>
<path d="M150 85 L200 120 L185 200 L150 140 Z" fill="${C.navyDk}" ${S}/>
<path d="M250 85 L200 120 L215 200 L250 140 Z" fill="${C.navyDk}" ${S}/>
${[175, 225].map((y) => `<circle cx="170" cy="${y}" r="8" fill="${C.brass}" stroke="${C.ink}" stroke-width="3"/><circle cx="230" cy="${y}" r="8" fill="${C.brass}" stroke="${C.ink}" stroke-width="3"/>`).join('')}
<path d="M200 200 V330" ${T} stroke="${C.navyDk}"/>
<path d="M115 260 H155 M245 260 H285" ${T} stroke="${C.navyDk}"/>`],

  towels: ['home', 'Cotton bath towels, set of two', `
<rect x="100" y="150" width="200" height="80" rx="14" fill="${C.sky}" ${S}/>
<rect x="90" y="235" width="220" height="90" rx="14" fill="${C.cream}" ${S}/>
<path d="M100 200 H300" stroke="#86a2b4" stroke-width="8"/>
<path d="M90 290 H310" stroke="${C.linenDk}" stroke-width="8"/>`],

  cardholder: ['accessories', 'Leather card holder', `
<rect x="110" y="120" width="180" height="120" rx="12" fill="${C.sky}" ${S}/>
<path d="M130 160 H230 M130 185 H200" ${T}/>
<rect x="100" y="170" width="200" height="150" rx="16" fill="${C.leather}" ${S}/>
<path d="M100 205 Q200 230 300 205" fill="none" stroke="${C.leatherDk}" stroke-width="5"/>
<rect x="100" y="170" width="200" height="150" rx="16" fill="none" stroke="${C.leatherDk}" stroke-width="2" stroke-dasharray="7 7" transform="translate(0 0) scale(1)"/>`],

  pen: ['stationery', 'Fountain pen', `
<g transform="rotate(-35 200 210)">
<rect x="120" y="185" width="170" height="50" rx="25" fill="${C.plum}" ${S}/>
<rect x="255" y="182" width="12" height="56" fill="${C.brass}" stroke="${C.ink}" stroke-width="3"/>
<path d="M120 192 L70 210 L120 228 Z" fill="${C.brass}" ${S}/>
<path d="M70 210 H110" stroke="${C.ink}" stroke-width="3"/>
<path d="M175 185 V140 Q175 130 185 130 H195" fill="none" stroke="${C.brass}" stroke-width="7" stroke-linecap="round"/>
</g>`],

  placemats: ['home', 'Woven placemats, set of four', `
${[0, 1, 2, 3].map((i) => `<ellipse cx="${200 + (i - 1.5) * 8}" cy="${300 - i * 34}" rx="130" ry="34" fill="${i % 2 ? '#c9a26b' : '#b48b55'}" ${S}/>`).join('')}
<path d="M90 198 Q200 220 310 198 M100 208 Q200 230 300 208" stroke="#94713f" stroke-width="3" fill="none"/>`],

  sneakers: ['apparel', 'Canvas sneakers', `
<path d="M70 300 V250 Q70 200 120 190 L170 180 Q200 175 215 200 L255 240 Q330 250 335 290 V300 Z" fill="${C.cream}" ${S}/>
<path d="M120 190 L170 180 Q200 175 215 200 L255 240 L150 245 Q120 230 120 190 Z" fill="${C.forest}" ${S}/>
<path d="M150 210 L190 200 M160 225 L200 215" stroke="${C.cream}" stroke-width="5" stroke-linecap="round"/>
<rect x="64" y="296" width="276" height="26" rx="10" fill="${C.white}" ${S}/>
<path d="M64 310 H340" stroke="${C.greyDk}" stroke-width="3"/>`],

  campmug: ['home', 'Enamel camp mug', `
<path d="M125 150 H265 L255 320 Q255 330 245 330 H145 Q135 330 135 320 Z" fill="${C.enamel}" ${S}/>
<ellipse cx="195" cy="150" rx="70" ry="13" fill="${C.navy}" ${S}/>
<path d="M265 180 Q310 182 310 225 Q310 268 258 268" fill="none" ${T} stroke-width="5"/>
<path d="M140 300 Q195 312 250 300" stroke="${C.navy}" stroke-width="8" fill="none"/>
<path d="M175 210 L195 185 L215 210 L235 190" stroke="${C.navy}" stroke-width="5" fill="none" stroke-linejoin="round"/>`],

  passport: ['accessories', 'Leather passport holder', `
<rect x="125" y="85" width="150" height="230" rx="12" fill="${C.forestDk}" ${S}/>
<rect x="138" y="98" width="124" height="204" rx="8" fill="none" stroke="${C.forest}" stroke-width="3" stroke-dasharray="6 6"/>
<circle cx="200" cy="170" r="30" fill="none" stroke="${C.brass}" stroke-width="6"/>
<path d="M170 170 H230 M200 140 Q215 170 200 200 Q185 170 200 140" stroke="${C.brass}" stroke-width="4" fill="none"/>
<path d="M165 240 H235 M175 260 H225" stroke="${C.brass}" stroke-width="5"/>`],
};

/**
 * The shared style strings (S, T) are sometimes followed by an override such as
 * `${T} stroke-width="6"`. Inline in HTML a duplicate attribute is tolerated,
 * but an SVG loaded through <img> is parsed as strict XML and a duplicate
 * attribute makes the whole file fail to render. Keep the LAST value of each
 * attribute (the override), once.
 */
function dedupeAttributes(svg) {
  return svg.replace(/<([a-zA-Z]+)((?:\s+[a-zA-Z:-]+="[^"]*")+)(\s*\/?)>/g, (whole, tag, attrs, end) => {
    const seen = new Map();
    for (const m of attrs.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)) {
      seen.delete(m[1]);
      seen.set(m[1], m[2]);
    }
    return `<${tag}${[...seen].map(([k, v]) => ` ${k}="${v}"`).join('')}${end}>`;
  });
}

mkdirSync(OUT, { recursive: true });
let n = 0;
for (const [sku, [cat, title, body]] of Object.entries(ART)) {
  writeFileSync(join(OUT, `${sku}.svg`), dedupeAttributes(frame(cat, title, body.trim())));
  n++;
}
console.log(`wrote ${n} SVGs to ${OUT}`);

// ---- Hero banner, category tiles and favicon --------------------------------
// Composed from the SAME product drawings (scaled and placed), so the banner
// and tiles are visibly one set with the catalogue. No new artwork style.
const art = (sku) => dedupeAttributes(ART[sku][2].trim());
// Drawings stand on y=338 of their 400px box; `floor` is where that line lands.
const place = (sku, x, floor, scale) => `<g transform="translate(${x} ${Math.round(floor - 338 * scale)}) scale(${scale})">${art(sku)}</g>`;
const shadow = (cx, cy, rx) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${Math.round(rx / 8)}" fill="${C.ink}" opacity="0.10"/>`;

const hero = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 480" role="img" aria-label="A shelf of Arbor goods: a tote, mugs, a plant, a notebook and a scarf">
<title>Arbor goods</title>
<rect width="1200" height="480" fill="#efe3d6"/>
<circle cx="1040" cy="80" r="220" fill="#ffffff" opacity="0.30"/>
<circle cx="140" cy="430" r="160" fill="#e2ebe3" opacity="0.9"/>
<rect x="0" y="392" width="1200" height="88" fill="#e7e1d5"/>
<path d="M0 392 H1200" stroke="${C.ink}" stroke-width="5"/>
${shadow(330, 392, 120)}${shadow(560, 392, 100)}${shadow(780, 392, 110)}${shadow(1000, 392, 110)}
${place("scarf", 40, 392, 0.55)}
${place("tote", 190, 392, 0.75)}
${place("mug", 420, 392, 0.62)}
${place("plant", 640, 392, 0.72)}
${place("notebook", 870, 392, 0.66)}
</svg>
`;
writeFileSync(join(OUT, "hero.svg"), hero);

const TILES = {
  apparel: ["Apparel: shirt, beanie and socks", ["shirt", "beanie", "socks"]],
  accessories: ["Accessories: tote, sunglasses and belt", ["tote", "sunglasses", "belt"]],
  home: ["Home: mugs, candle and plant", ["mug", "candle", "plant"]],
  stationery: ["Stationery: notebook and fountain pen", ["notebook", "pen", "notebook"]],
};
for (const [cat, [label, skus]] of Object.entries(TILES)) {
  const [a, b, c] = skus;
  const tile = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 360" role="img" aria-label="${label}">
<title>${label}</title>
<rect width="600" height="360" fill="${BG[cat]}"/>
<circle cx="500" cy="60" r="120" fill="#ffffff" opacity="0.30"/>
${shadow(300, 318, 230)}
${place(a, 10, 318, 0.68)}${place(b, 200, 318, 0.72)}${c === a ? "" : place(c, 330, 318, 0.66)}
</svg>
`;
  writeFileSync(join(OUT, `cat-${cat}.svg`), tile);
}

writeFileSync(join(OUT, "favicon.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#7a2e3b"/><path d="M32 12 L48 44 H16 Z" fill="#f7f2e8"/><rect x="29" y="44" width="6" height="9" fill="#f7f2e8"/></svg>
`);
console.log("wrote hero.svg, 4 category tiles and favicon.svg");
