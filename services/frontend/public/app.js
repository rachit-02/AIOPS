/**
 * Arbor storefront.
 *
 * Every figure on screen comes from the real backend through the gateway:
 *   GET  /api/products?q&category&minPrice&maxPrice&inStock&minRating&sort
 *                                       product service — search, filter, sort (server-side)
 *   GET  /api/products/:id/reviews      orders service  — verified-buyer reviews (read path)
 *   POST /api/products/:id/reviews      order service   — write a review (verified buyers only)
 *   GET  /api/products/:id/also-bought  orders service  — co-occurrence in real orders (SQL, no model)
 *   GET  /api/users/me/wishlist         user service    — the wishlist follows the account
 *   GET  /api/promo-codes               order service   — which codes exist
 *   POST /api/orders                    order service   — reserves stock, charges, writes
 *   GET  /api/orders                    orders service  — history + timeline (READ path, SELECT-only)
 *   GET  /api/status                    gateway         — the customer status badge
 *
 * There is no mock catalogue and no scripted error anywhere. Both failure paths
 * — the seeded address bug and the payment decline — render whatever the
 * backend actually returned, status code and body included.
 *
 * WHAT IS DELIBERATELY *NOT* DECIDED HERE
 * Prices, the promo discount and the payment outcome are all computed by the
 * order service. This file sends a promo CODE and a currency, never an amount.
 * Anything the browser can edit is a suggestion, not a rule.
 *
 * The admin panel lives in /admin.js and is only downloaded by an admin.
 */

const API = '/api';

// Must match FX_RATES in services/order/src/commerce.js. The server stores the
// rate it actually used on each order, so a mismatch here can only ever affect
// a preview, never what someone was charged.
const RATES = { USD: 1, INR: 83 };
const SYMBOL = { USD: '$', INR: '₹' };

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const storage = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};
const debounce = (fn, ms) => {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
};

let currency = storage.get('arbor-currency') === 'INR' ? 'INR' : 'USD';

/** Format USD cents in the currently displayed currency. */
function money(usdCents) {
  const v = (usdCents / 100) * RATES[currency];
  return currency === 'INR' ? `₹${Math.round(v).toLocaleString('en-IN')}` : `$${v.toFixed(2)}`;
}

/**
 * Format an order's ORIGINAL charged amount — never re-converted.
 * An order is a historical fact: switching the display toggle afterwards must
 * not change what the customer was charged.
 */
function chargedMoney(order) {
  const sym = SYMBOL[order.currency] ?? '';
  const amt = Number(order.charged_amount);
  return order.currency === 'INR'
    ? `${sym}${Math.round(amt).toLocaleString('en-IN')}`
    : `${sym}${amt.toFixed(2)}`;
}

/** Visual stars (hidden from screen readers) + a spoken rating. */
function stars(r) {
  const n = Math.max(0, Math.min(5, Math.round(Number(r) || 0)));
  return `<span class="stars" aria-hidden="true">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span><span class="sr-only">${Number(r).toFixed(1)} out of 5</span>`;
}

/**
 * fetch() wrapper. Never hangs forever: 15 s timeout, so no spinner can spin
 * indefinitely. Throws only on network failure / timeout.
 */
async function api(path, { method = 'GET', body, token, idempotencyKey, timeoutMs = 15000 } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

// ---------------------------------------------------------------------------
// Modals: one helper so every dialog traps focus, closes on Esc and returns
// focus to whatever opened it.
// ---------------------------------------------------------------------------
const openStack = [];
function openModal(scrimId, opener = document.activeElement) {
  const scrim = $(scrimId);
  if (!scrim.classList.contains('open')) openStack.push({ scrimId, opener });
  scrim.classList.add('open');
  const first = scrim.querySelector('[autofocus], input, button, [tabindex="0"]');
  first?.focus({ preventScroll: true });
}
function closeModal(scrimId) {
  const scrim = $(scrimId);
  if (!scrim.classList.contains('open')) return;
  scrim.classList.remove('open');
  const i = openStack.findIndex((m) => m.scrimId === scrimId);
  const [entry] = i >= 0 ? openStack.splice(i, 1) : [];
  entry?.opener?.focus?.({ preventScroll: true });
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !openStack.length) return;
  const scrim = $(openStack.at(-1).scrimId);
  const items = [...scrim.querySelectorAll('button, [href], input, select, textarea, [tabindex="0"]')].filter((el) => !el.disabled && el.offsetParent !== null);
  if (!items.length) return;
  const [first, last] = [items[0], items.at(-1)];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});

// ---------------------------------------------------------------------------
// Session
//
// The gateway requires a verified JWT for POST /orders and strips any
// client-supplied x-user-id, so identity can only come from a token it issued.
// By default a throwaway guest account is kept in localStorage. Signing in
// (e.g. as staff, for the admin panel) replaces it; the ROLE comes from the
// signed token and is enforced by the gateway, never by this file.
// ---------------------------------------------------------------------------
const SESSION_KEY = 'arbor-session';
let sessionPromise = null;

async function createSession() {
  const stored = storage.get(SESSION_KEY);
  if (stored) {
    try {
      const s = JSON.parse(stored);
      // Tokens last an hour. Rather than decode and check expiry, probe a cheap
      // authenticated endpoint: a 401 means we transparently make a new one.
      if ((await api('/users/me', { token: s.token })).ok) return s;
      // A signed-in (non-guest) account whose token expired: back to guest.
    } catch {
      /* fall through */
    }
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const email = `guest-${Date.now().toString(36)}-${rand}@arbor.local`;
  const password = `pw-${rand}-${Math.random().toString(36).slice(2, 10)}`;

  const reg = await api('/auth/register', { method: 'POST', body: { email, name: 'Arbor Guest', password } });
  if (!reg.ok) throw new Error(`could not create a guest session (${reg.status})`);
  const login = await api('/auth/login', { method: 'POST', body: { email, password } });
  if (!login.ok || !login.data?.token) throw new Error(`could not sign in (${login.status})`);

  const session = { email, token: login.data.token, role: login.data.role ?? 'customer', guest: true };
  storage.set(SESSION_KEY, JSON.stringify(session));
  return session;
}

/** One session for the page; concurrent callers share the same promise. */
function getSession() {
  sessionPromise ??= createSession().catch((err) => {
    sessionPromise = null;
    throw err;
  });
  return sessionPromise;
}

async function signIn(email, password) {
  const r = await api('/auth/login', { method: 'POST', body: { email, password } });
  if (!r.ok || !r.data?.token) return r;
  const session = { email: email.toLowerCase(), token: r.data.token, role: r.data.role ?? 'customer', guest: false };
  storage.set(SESSION_KEY, JSON.stringify(session));
  sessionPromise = Promise.resolve(session);
  return r;
}

function signOut() {
  storage.del(SESSION_KEY);
  sessionPromise = null;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let products = []; // the FULL catalogue (cart maths, names, stock) — grid results are ids into it
let gridIds = null; // ids returned by the server for the current filters (null = loading)
let gridState = 'loading'; // loading | ok | error
let orders = [];
let ordersError = null; // HTTP status (0 = network) of the last failed history load, or null
let promoCodeHints = [];
let appliedPromo = null; // { code, label } — the DISCOUNT is the server's to compute
let imageManifest = { images: {} };
/** Content hash of public/images (set by the server): versioned image URLs are cached for a year. */
const IMG_V = window.ARBOR_ASSETS?.['/images'] ? `?v=${window.ARBOR_ASSETS['/images']}` : '';

const filters = { category: 'all', q: '', minPrice: '', maxPrice: '', inStock: false, minRating: '', sort: 'featured' };

const cart = new Map(); // productId -> qty
const wishlist = new Set(); // server-side (user service); see loadWishlist()

const productById = (id) => products.find((p) => p.id === Number(id));
const catLabel = (c) => c[0].toUpperCase() + c.slice(1);

// ---------------------------------------------------------------------------
// Images: a real photo when the pipeline produced one (manifest.json), else
// the product's original SVG illustration. Fixed 1:1 boxes, width/height set,
// lazy below the fold — no layout shift either way.
// ---------------------------------------------------------------------------
function photoFor(p, name) {
  const m = imageManifest.images?.[p.sku];
  if (!m) return null;
  const g = m.gallery?.find((x) => x.name === (name ?? p.sku)) ?? { name: p.sku, widths: m.widths };
  return { ...g, lqip: m.lqip };
}

function imgMarkup(p, { sizes = '(max-width: 560px) 50vw, 240px', eager = false, name, alt = p.name } = {}) {
  const load = eager ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"';
  const ph = photoFor(p, name);
  if (ph) {
    const set = (ext) => ph.widths.map((w) => `/images/photos/${ph.name}-${w}.${ext}${IMG_V} ${w}w`).join(', ');
    return `<picture>
      <source type="image/webp" srcset="${set('webp')}" sizes="${sizes}" />
      <img src="/images/photos/${ph.name}-${ph.widths.at(-1)}.jpg${IMG_V}" srcset="${set('jpg')}" sizes="${sizes}"
           alt="${esc(alt)}" width="400" height="400" ${load} decoding="async" />
    </picture>`;
  }
  // The parent is captured BEFORE removing the img: remove() detaches the node,
  // after which this.parentElement is null and the placeholder class silently
  // never gets added — the bug that made an earlier build show blank tiles.
  return `<img src="/images/${esc(p.sku)}.svg${IMG_V}" alt="${esc(alt)}" width="400" height="400" ${load} decoding="async"
       onerror="var b=this.parentElement; this.remove(); if(b) b.classList.add('placeholder');" />`;
}

/**
 * Image cell. `inner` is markup rendered on top of the image (the wishlist
 * heart). Kept with this signature: the checkout code below uses it too.
 */
function visual(p, cls, attrs = '', inner = '', opts = {}) {
  const ph = photoFor(p);
  const bg = ph?.lqip ? ` lqip" style="background-image:url('${ph.lqip}')` : '';
  return `<div class="${cls}${bg}" data-sku="${esc(p.sku)}" ${attrs}>${imgMarkup(p, opts)}${inner}</div>`;
}

// ---------------------------------------------------------------------------
// Catalogue: search, filter and sort run on the SERVER (one indexed,
// parameterised query); the browser debounces typing and ignores stale replies.
// ---------------------------------------------------------------------------
function filterQuery() {
  const p = new URLSearchParams();
  if (filters.q.trim()) p.set('q', filters.q.trim());
  if (filters.category !== 'all' && filters.category !== 'wishlist') p.set('category', filters.category);
  // Prices are typed in the DISPLAY currency; the API filters in USD cents.
  const toCents = (v) => Math.round((Number(v) / RATES[currency]) * 100);
  if (filters.minPrice !== '' && Number(filters.minPrice) >= 0) p.set('minPrice', toCents(filters.minPrice));
  if (filters.maxPrice !== '' && Number(filters.maxPrice) > 0) p.set('maxPrice', toCents(filters.maxPrice));
  if (filters.inStock) p.set('inStock', '1');
  if (filters.minRating) p.set('minRating', filters.minRating);
  if (filters.sort !== 'featured') p.set('sort', filters.sort);
  return p.toString();
}
const filtersActive = () =>
  Boolean(filters.q.trim() || filters.minPrice !== '' || filters.maxPrice !== '' || filters.inStock || filters.minRating || filters.category !== 'all');

/** Merge fresh product rows into the full catalogue (stock, rating change). */
function mergeProducts(rows) {
  for (const p of rows) {
    const i = products.findIndex((x) => x.id === p.id);
    if (i >= 0) products[i] = p;
    else products.push(p);
  }
}

let searchSeq = 0;
async function runSearch() {
  const seq = ++searchSeq;
  $('grid').setAttribute('aria-busy', 'true');
  let res;
  try {
    res = await api(`/products${filterQuery() ? `?${filterQuery()}` : ''}`);
  } catch {
    res = { ok: false, status: 0 };
  }
  if (seq !== searchSeq) return; // a newer search already answered
  $('grid').setAttribute('aria-busy', 'false');
  if (!res.ok || !Array.isArray(res.data)) {
    gridState = 'error';
    renderGrid();
    return;
  }
  mergeProducts(res.data);
  gridIds = res.data.map((p) => p.id);
  gridState = 'ok';
  renderGrid();
}
const searchSoon = debounce(runSearch, 250);

/** Full catalogue (for the cart and names) + the current filtered grid. */
async function loadProducts() {
  let res;
  try {
    res = await api('/products');
  } catch {
    res = { ok: false, status: 0 };
  }
  if (res.ok && Array.isArray(res.data)) {
    products = res.data;
    renderTabs();
    renderCategoryTiles();
  }
  await runSearch();
}

function renderTabs() {
  // Categories are derived from the data, so adding a product in a new
  // category needs no frontend change.
  const cats = [...new Set(products.map((p) => p.category))].sort();
  const tabs = [['all', 'All'], ...cats.map((c) => [c, catLabel(c)]), ['wishlist', '♥ Wishlist']];
  $('navTabs').innerHTML = tabs
    .map(([id, label]) => `<button class="navtab" data-cat="${id}" aria-pressed="${id === filters.category}">${label}</button>`)
    .join('');
}

function renderCategoryTiles() {
  const cats = [...new Set(products.map((p) => p.category))].sort();
  $('catTiles').innerHTML = cats
    .map((c) => `<button class="cat-tile" data-cat="${c}" aria-pressed="${filters.category === c}">
        <img src="/images/cat-${esc(c)}.svg${IMG_V}" alt="" width="600" height="360" loading="lazy" decoding="async"
             onerror="this.remove()" />
        <span>${esc(catLabel(c))}</span>
      </button>`)
    .join('');
}

function setCategory(cat) {
  filters.category = cat;
  renderTabs();
  renderCategoryTiles();
  syncClearButton();
  if (cat === 'wishlist') renderGrid();
  else runSearch();
}

function syncClearButton() {
  $('clearFilters').hidden = !filtersActive();
}

function skeletonCards(n = 8) {
  return Array.from({ length: n }, () => `<article class="card is-skeleton" aria-hidden="true">
      <div class="card-visual skeleton"></div>
      <div class="card-body"><div class="sk-line skeleton w40"></div><div class="sk-line skeleton w80"></div>
        <div class="sk-line skeleton w60"></div><div class="sk-btn skeleton"></div></div>
    </article>`).join('');
}

function renderGrid() {
  const grid = $('grid');
  const count = $('resultCount');
  if (gridState === 'error') {
    grid.innerHTML = `<div class="empty-grid error" role="alert">
        <p>We can't load the catalogue right now — our team has been alerted.</p>
        <button class="btn btn-ghost" id="retryGrid">Try again</button></div>`;
    count.textContent = '';
    $('retryGrid').addEventListener('click', () => {
      gridState = 'loading';
      renderGrid();
      loadProducts();
    });
    return;
  }
  if (gridState === 'loading' || gridIds === null) {
    grid.innerHTML = skeletonCards();
    count.textContent = 'Loading products…';
    return;
  }
  const list = filters.category === 'wishlist'
    ? products.filter((p) => wishlist.has(p.id))
    : gridIds.map(productById).filter(Boolean);
  count.textContent = filters.category === 'wishlist'
    ? `${list.length} saved item${list.length === 1 ? '' : 's'}`
    : `${list.length} product${list.length === 1 ? '' : 's'}${filtersActive() ? ' match your filters' : ''}`;
  if (!list.length) {
    grid.innerHTML = filters.category === 'wishlist'
      ? '<div class="empty-grid"><p>Nothing saved yet — tap the heart on a product.</p></div>'
      : '<div class="empty-grid"><p>No products match those filters.</p><button class="btn btn-ghost" id="emptyClear">Clear filters</button></div>';
    $('emptyClear')?.addEventListener('click', clearFilters);
    return;
  }
  grid.innerHTML = list
    .map((p, i) => {
      const out = p.stock <= 0;
      const wished = wishlist.has(p.id);
      const heart = `<button class="wish-btn${wished ? ' active' : ''}" data-wish="${p.id}"
          aria-label="${wished ? 'Remove' : 'Save'} ${esc(p.name)} ${wished ? 'from' : 'to'} wishlist" aria-pressed="${wished}">${wished ? '♥' : '♡'}</button>`;
      return `<article class="card">
        ${visual(p, 'card-visual', `data-qv="${p.id}"`, heart, { eager: i < 4 })}
        <div class="card-body">
          <div class="card-tag">${esc(p.category)}</div>
          <h3 class="card-name"><button data-qv="${p.id}">${esc(p.name)}</button></h3>
          <div class="card-rating">${stars(p.rating)} <b>${Number(p.rating).toFixed(1)}</b> (${p.review_count})</div>
          <div class="card-price">${money(p.price_cents)}</div>
          <div class="card-stock${p.stock > 0 && p.stock <= 5 ? ' low' : ''}">${out ? 'Out of stock' : p.stock <= 5 ? `Only ${p.stock} left` : `${p.stock} in stock`}</div>
          <button class="card-add" data-id="${p.id}" ${out ? 'disabled' : ''} aria-label="${out ? `Unavailable: ${esc(p.name)}` : `Add to cart: ${esc(p.name)}`}">${out ? 'Unavailable' : 'Add to cart'}</button>
        </div>
      </article>`;
    })
    .join('');
}

function clearFilters() {
  Object.assign(filters, { category: 'all', q: '', minPrice: '', maxPrice: '', inStock: false, minRating: '' });
  $('searchInput').value = '';
  $('minPrice').value = '';
  $('maxPrice').value = '';
  $('inStock').checked = false;
  $('minRating').value = '';
  setCategory('all');
}

// ---------------------------------------------------------------------------
// Wishlist — stored by the user service, so it follows the account. Updates
// are optimistic and roll back (with a message) if the server says no.
// ---------------------------------------------------------------------------
async function loadWishlist() {
  try {
    const s = await getSession();
    const r = await api('/users/me/wishlist', { token: s.token });
    if (!r.ok) return;
    wishlist.clear();
    for (const id of r.data.product_ids ?? []) wishlist.add(id);
    // One-time move of a wishlist saved by the old, browser-only version.
    const legacy = JSON.parse(storage.get('arbor-wishlist') || '[]');
    for (const id of legacy) {
      if (!wishlist.has(id) && (await api(`/users/me/wishlist/${id}`, { method: 'PUT', token: s.token })).ok) wishlist.add(id);
    }
    storage.del('arbor-wishlist');
  } catch {
    /* the hearts just start empty */
  }
  updateBadges();
  syncHearts();
}

async function toggleWish(id) {
  const n = Number(id);
  const had = wishlist.has(n);
  if (had) wishlist.delete(n);
  else wishlist.add(n);
  updateBadges();
  syncHearts();
  if ($('qvScrim').classList.contains('open') && qvCurrent === n) updateQvWish();
  try {
    const s = await getSession();
    const r = await api(`/users/me/wishlist/${n}`, { method: had ? 'DELETE' : 'PUT', token: s.token });
    if (!r.ok) throw new Error(String(r.status));
  } catch {
    if (had) wishlist.add(n);
    else wishlist.delete(n);
    updateBadges();
    syncHearts();
    if (qvCurrent === n) updateQvWish();
    toast("We couldn't update your wishlist — please try again.");
  }
}

/** Update the hearts in place (no grid rebuild) after the wishlist changes. */
function syncHearts() {
  if (filters.category === 'wishlist') return renderGrid();
  document.querySelectorAll('#grid [data-wish]').forEach((b) => {
    const p = productById(b.dataset.wish);
    const on = wishlist.has(Number(b.dataset.wish));
    b.classList.toggle('active', on);
    b.textContent = on ? '♥' : '♡';
    b.setAttribute('aria-pressed', String(on));
    if (p) b.setAttribute('aria-label', `${on ? 'Remove' : 'Save'} ${p.name} ${on ? 'from' : 'to'} wishlist`);
  });
}

function updateBadges() {
  const set = (id, btnId, n, label) => {
    const el = $(id);
    el.textContent = n;
    el.hidden = n === 0;
    $(btnId).setAttribute('aria-label', n ? `${label}, ${n} item${n === 1 ? '' : 's'}` : label);
  };
  set('cartCount', 'cartBtn', [...cart.values()].reduce((a, b) => a + b, 0), 'Open cart');
  set('wishCount', 'wishBtn', wishlist.size, 'Wishlist');
  set('ordersCount', 'ordersBtn', orders.length, 'Order history');
}

// ---------------------------------------------------------------------------
// Product page: gallery + zoom, live stock, delivery estimate, reviews,
// "customers also bought". Opens over the shop (no navigation, no reload).
// ---------------------------------------------------------------------------
let qvCurrent = null;

/** Business-day delivery window (Mon–Fri), 3–5 days out. An estimate, labelled as one. */
function deliveryWindow(from = new Date()) {
  const add = (n) => {
    const d = new Date(from);
    while (n > 0) {
      d.setDate(d.getDate() + 1);
      if (d.getDay() !== 0 && d.getDay() !== 6) n--;
    }
    return d;
  };
  const f = (d) => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${f(add(3))} – ${f(add(5))}`;
}

function stockIndicator(p) {
  if (p.stock <= 0) return ['out', 'Out of stock'];
  if (p.stock <= 5) return ['low', `Only ${p.stock} left — order soon`];
  return ['in', 'In stock'];
}

function setGalleryImage(p, name) {
  const vis = $('qvVisual');
  vis.classList.remove('placeholder', 'zoomed');
  vis.setAttribute('aria-pressed', 'false');
  vis.dataset.sku = p.sku;
  vis.innerHTML = imgMarkup(p, { eager: true, sizes: '(max-width: 860px) 100vw, 440px', name, alt: p.name });
  document.querySelectorAll('#qvThumbs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.name === (name ?? p.sku))));
}

function openQuickView(id) {
  const p = productById(id);
  if (!p) return;
  qvCurrent = p.id;
  $('qvTitle').textContent = p.name;
  const gallery = imageManifest.images?.[p.sku]?.gallery ?? [];
  $('qvThumbs').innerHTML = gallery.length > 1
    ? gallery.map((g, i) => `<button data-name="${esc(g.name)}" aria-label="Show image ${i + 1} of ${gallery.length}" aria-pressed="${i === 0}">
        ${imgMarkup(p, { name: g.name, sizes: '64px', alt: '' })}</button>`).join('')
    : '';
  setGalleryImage(p);
  $('qvRating').innerHTML = `${stars(p.rating)} <b>${Number(p.rating).toFixed(1)}</b> (${p.review_count} reviews)`;
  $('qvPrice').textContent = money(p.price_cents);
  const [cls, text] = stockIndicator(p);
  $('qvStock').className = `pdp-stock ${cls}`;
  $('qvStock').textContent = text;
  $('qvDelivery').textContent = p.stock > 0 ? `Estimated delivery ${deliveryWindow()} (3–5 working days)` : '';
  $('qvDesc').textContent = p.description || '';
  $('qvNote').textContent = '';
  $('qvAdd').disabled = p.stock <= 0;
  updateQvWish();
  openModal('qvScrim');
  loadAlsoBought(p);
  loadReviews(p);
}
const updateQvWish = () => {
  const on = wishlist.has(qvCurrent);
  $('qvWish').textContent = on ? '♥ Saved' : '♡ Save';
  $('qvWish').setAttribute('aria-pressed', String(on));
};
const closeQv = () => {
  closeModal('qvScrim');
  qvCurrent = null;
};

function miniCard(p) {
  return `<button class="mini-card" data-open="${p.id}" aria-label="${esc(p.name)}, ${money(p.price_cents)}">
      <span class="mv">${imgMarkup(p, { sizes: '120px', alt: '' })}</span>
      <span>${esc(p.name)}</span><small>${money(p.price_cents)}</small></button>`;
}

async function loadAlsoBought(p) {
  const grid = $('alsoGrid');
  grid.innerHTML = Array.from({ length: 4 }, () => '<div class="mini-card skeleton" style="aspect-ratio:3/4"></div>').join('');
  let data = null;
  try {
    const r = await api(`/products/${p.id}/also-bought`);
    if (r.ok) data = r.data;
  } catch {
    /* fall back below */
  }
  if (qvCurrent !== p.id) return;
  // Real co-occurrence first; then bestsellers in the same category, then any
  // bestseller, then (if the service is down) same-category by rating.
  const picked = [];
  const add = (id) => {
    const q = productById(id);
    if (q && q.id !== p.id && !picked.includes(q) && picked.length < 4) picked.push(q);
  };
  (data?.items ?? []).forEach((i) => add(i.product_id));
  const together = picked.length;
  const fallback = (data?.fallback ?? []).map((i) => productById(i.product_id)).filter(Boolean);
  fallback.filter((q) => q.category === p.category).forEach((q) => add(q.id));
  fallback.forEach((q) => add(q.id));
  products.filter((q) => q.category === p.category).sort((a, b) => b.rating - a.rating).forEach((q) => add(q.id));
  // The heading says only what is true of the list shown.
  $('alsoTitle').textContent = together
    ? 'Customers also bought'
    : picked.every((q) => q.category === p.category) ? `Popular in ${catLabel(p.category)}` : 'You might also like';
  grid.innerHTML = picked.map(miniCard).join('');
  $('alsoSection').hidden = picked.length === 0;
}

function reviewForm(p, mine) {
  const r = mine?.rating ?? 0;
  return `<form class="review-form" id="reviewForm" novalidate>
      <fieldset class="star-input"><legend>${mine ? 'Update your review' : 'Your rating'}</legend>
        ${[1, 2, 3, 4, 5].map((n) => `<input type="radio" name="rating" id="rs${n}" value="${n}" ${n === r ? 'checked' : ''} />
          <label for="rs${n}" class="${n <= r ? 'on' : ''}" title="${n} star${n > 1 ? 's' : ''}">★<span class="sr-only">${n} star${n > 1 ? 's' : ''}</span></label>`).join('')}
      </fieldset>
      <div class="field"><label for="rvTitle">Title</label><input id="rvTitle" maxlength="120" value="${esc(mine?.title ?? '')}" /></div>
      <div class="field"><label for="rvBody">Review</label><textarea id="rvBody" maxlength="2000">${esc(mine?.body ?? '')}</textarea></div>
      <div class="form-error" id="rvError" role="alert"></div>
      <button class="btn btn-primary" type="submit">${mine ? 'Update review' : 'Post review'}</button>
    </form>`;
}

async function loadReviews(p) {
  const box = $('reviewsBox');
  box.innerHTML = '<div class="sk-line skeleton w60"></div><div class="sk-line skeleton w80"></div><div class="sk-line skeleton w40"></div>';
  let r;
  try {
    const s = await getSession().catch(() => null);
    r = await api(`/products/${p.id}/reviews`, { token: s?.token });
  } catch {
    r = { ok: false };
  }
  if (qvCurrent !== p.id) return;
  if (!r.ok) {
    box.innerHTML = '<p class="muted small">Reviews are unavailable right now — please check back shortly.</p>';
    return;
  }
  const { reviews = [], can_review: canReview, verified } = r.data;
  const mine = reviews.find((x) => x.mine);
  const summary = verified?.count
    ? `<p class="small"><span class="verified">✓ Verified buyers</span> ${stars(verified.average)} <b>${Number(verified.average).toFixed(1)}</b> from ${verified.count} review${verified.count === 1 ? '' : 's'} · overall ${Number(p.rating).toFixed(1)} (${p.review_count})</p>`
    : '<p class="small muted">No verified-buyer reviews yet.</p>';
  const list = reviews.map((x) => `<article class="review">
      <div class="review-head">${stars(x.rating)} <b>${esc(x.title || 'No title')}</b>
        <span class="verified">✓ ${esc(x.author)}</span><span class="muted small">${new Date(x.created_at).toLocaleDateString('en-GB')}</span></div>
      ${x.body ? `<p>${esc(x.body)}</p>` : ''}
    </article>`).join('');
  box.innerHTML = summary + list + (canReview ? reviewForm(p, mine) : '<p class="small muted">Only customers who have bought this item can review it.</p>');
  const form = $('reviewForm');
  if (!form) return;
  form.addEventListener('change', (e) => {
    if (e.target.name !== 'rating') return;
    const v = Number(e.target.value);
    form.querySelectorAll('.star-input label').forEach((l, i) => l.classList.toggle('on', i < v));
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const rating = Number(form.querySelector('input[name="rating"]:checked')?.value);
    if (!rating) {
      $('rvError').textContent = 'Choose a star rating.';
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const s = await getSession();
      const res = await api(`/products/${p.id}/reviews`, {
        method: 'POST', token: s.token, body: { rating, title: $('rvTitle').value, body: $('rvBody').value },
      });
      if (!res.ok) {
        $('rvError').textContent = res.data?.error ?? `Could not post your review (${res.status}).`;
        btn.disabled = false;
        return;
      }
      if (res.data.product) mergeProducts([{ ...p, ...res.data.product }]);
      toast('Thanks — your review is live.');
      renderGrid();
      const fresh = productById(p.id);
      $('qvRating').innerHTML = `${stars(fresh.rating)} <b>${Number(fresh.rating).toFixed(1)}</b> (${fresh.review_count} reviews)`;
      loadReviews(fresh);
    } catch {
      $('rvError').textContent = 'Could not reach the shop — please try again.';
      btn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------
/** Per cart line, a message explaining why its quantity was capped or rejected. */
const stockNotes = new Map(); // productId -> text

const stockLimitText = (p) =>
  p.stock <= 0 ? `${p.name} is out of stock.` : `Only ${p.stock} in stock — all of them are already in your cart.`;

/** Show a stock-limit message beside the Add button that was pressed. */
function showCardNote(id, text) {
  const body = document.querySelector(`.card-add[data-id="${id}"]`)?.closest('.card-body');
  if (!body) return;
  let note = body.querySelector('.stock-note');
  if (!note) {
    note = document.createElement('div');
    note.className = 'stock-note';
    note.setAttribute('role', 'status');
    body.querySelector('.card-add').before(note);
  }
  note.textContent = text;
}

/**
 * Returns true if the item was added. Never fails silently: hitting the stock
 * limit says so on the card (and in quick view).
 */
function addToCart(id) {
  const p = productById(id);
  if (!p) return false;
  const next = (cart.get(p.id) ?? 0) + 1;
  // Client-side guard only. The authoritative check is the atomic
  // `UPDATE ... WHERE stock >= qty` in the product service, which answers 409.
  if (next > p.stock) {
    const text = stockLimitText(p);
    showCardNote(p.id, text);
    if (qvCurrent === p.id) $('qvNote').textContent = text;
    return false;
  }
  cart.set(p.id, next);
  updateBadges();
  openDrawer();
  return true;
}

/**
 * Re-read live stock and cap the cart to it. The grid's numbers are a snapshot
 * from page load, and other shoppers (and scripts/traffic.sh) keep buying.
 * Lines that had to change get an inline note rather than changing silently.
 */
async function refreshStock() {
  const res = await api('/products');
  if (!res.ok || !Array.isArray(res.data)) return;
  products = res.data;
  renderGrid();
  for (const [id, qty] of cart) {
    const p = productById(id);
    if (!p) continue;
    if (p.stock <= 0) {
      cart.delete(id);
      stockNotes.delete(id);
      showCardNote(id, `${p.name} sold out and was removed from your cart.`);
    } else if (qty > p.stock) {
      cart.set(id, p.stock);
      stockNotes.set(id, `Only ${p.stock} left — quantity reduced from ${qty}.`);
    }
  }
  updateBadges();
  if (step === 'cart' && $('drawer').classList.contains('open')) {
    renderCart();
    $('nextBtn').disabled = cart.size === 0;
  }
}

const subtotalCents = () =>
  [...cart.entries()].reduce((s, [id, q]) => s + (productById(id)?.price_cents ?? 0) * q, 0);

/** Preview only. The authoritative discount is computed by the order service. */
const previewDiscountCents = () => {
  if (!appliedPromo) return 0;
  return Math.min(subtotalCents(), Math.floor(subtotalCents() * appliedPromo.rate));
};

function renderCart() {
  const list = $('cartList');
  const summary = $('cartSummary');
  if (cart.size === 0) {
    list.innerHTML = '<div class="empty-cart">Your cart is empty.</div>';
    summary.innerHTML = '';
    return;
  }
  list.innerHTML = [...cart.entries()]
    .map(([id, qty]) => {
      const p = productById(id);
      if (!p) return '';
      return `<div class="cart-row">
        ${visual(p, 'cart-row-visual')}
        <div class="cart-row-meta">
          <div class="n">${esc(p.name)}</div>
          <div class="p">${money(p.price_cents)}</div>
          <div class="stock-note" role="status">${esc(
            stockNotes.get(Number(id)) ?? (qty >= p.stock ? `Max available — only ${p.stock} in stock` : ''),
          )}</div>
        </div>
        <div class="qty">
          <button data-id="${id}" data-d="-1" aria-label="Remove one ${esc(p.name)}">−</button>
          <span>${qty}</span>
          <button data-id="${id}" data-d="1" ${qty >= p.stock ? 'disabled' : ''}
                  title="${qty >= p.stock ? `Only ${p.stock} in stock` : ''}" aria-label="Add one ${esc(p.name)}">+</button>
        </div>
      </div>`;
    })
    .join('');

  const sub = subtotalCents();
  const disc = previewDiscountCents();
  summary.innerHTML = `
    <div class="promo-row">
      <input type="text" id="promoInput" placeholder="Promo code${promoCodeHints.length ? ` (try ${promoCodeHints[0]})` : ''}"
             value="${appliedPromo ? esc(appliedPromo.code) : ''}" aria-label="Promo code" />
      <button class="promo-apply" id="promoApply">Apply</button>
    </div>
    <div class="promo-hint ${appliedPromo ? 'ok' : ''}" id="promoHint">${
      appliedPromo ? `✓ ${Math.round(appliedPromo.rate * 100)}% off applied` : ''
    }</div>
    <div class="sum-row"><span>Subtotal</span><span>${money(sub)}</span></div>
    ${disc > 0 ? `<div class="sum-row" style="color:var(--ok)"><span>Discount</span><span>−${money(disc)}</span></div>` : ''}
    <div class="sum-row total"><span>Total</span><span>${money(sub - disc)}</span></div>`;

  $('promoApply').addEventListener('click', applyPromoLocally);
  $('promoInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyPromoLocally();
  });
}

/**
 * Local promo check, for immediate feedback only.
 *
 * The code list comes from the order service, and the discount that actually
 * applies is recomputed there at checkout from prices the client never supplied.
 * This is a preview of the server's answer, not the answer.
 */
const LOCAL_RATES = { WELCOME10: 0.1, SHIP5: 0.05 };
function applyPromoLocally() {
  const input = $('promoInput');
  const hint = $('promoHint');
  const code = input.value.trim().toUpperCase();
  input.classList.remove('valid', 'invalid');
  if (!code) {
    appliedPromo = null;
    renderCart();
    return;
  }
  if (promoCodeHints.includes(code)) {
    appliedPromo = { code, rate: LOCAL_RATES[code] ?? 0 };
    input.classList.add('valid');
    hint.textContent = `✓ ${Math.round(appliedPromo.rate * 100)}% off — applied by the server at checkout`;
    hint.className = 'promo-hint ok';
  } else {
    appliedPromo = null;
    input.classList.add('invalid');
    hint.textContent = 'invalid code';
    hint.className = 'promo-hint err';
  }
  // Patch the totals in place rather than re-rendering: a full renderCart()
  // would rebuild the input, dropping focus and wiping the message just set.
  const sub = subtotalCents();
  const disc = previewDiscountCents();
  const rows = [...$('cartSummary').querySelectorAll('.sum-row')];
  const totalRow = rows.find((r) => r.classList.contains('total'));
  const discRow = rows.find((r) => !r.classList.contains('total') && r.firstElementChild.textContent === 'Discount');
  if (totalRow) totalRow.lastElementChild.textContent = money(sub - disc);
  if (discRow) {
    discRow.hidden = disc === 0;
    discRow.lastElementChild.textContent = `−${money(disc)}`;
  } else if (disc > 0 && totalRow) {
    totalRow.insertAdjacentHTML(
      'beforebegin',
      `<div class="sum-row" style="color:var(--ok)"><span>Discount</span><span>−${money(disc)}</span></div>`,
    );
  }
}

// ---------------------------------------------------------------------------
// Validation — real, and gating submission
// ---------------------------------------------------------------------------
function setField(inputId, hintId, valid, msg) {
  const input = $(inputId);
  const hint = $(hintId);
  input.classList.remove('valid', 'invalid');
  if (input.value.trim() === '') {
    hint.textContent = '';
    hint.className = 'field-hint';
    return;
  }
  input.classList.add(valid ? 'valid' : 'invalid');
  hint.textContent = valid ? '✓ looks good' : msg;
  hint.className = `field-hint ${valid ? 'ok' : 'err'}`;
}

/** True when the demo switch is on: this order is sent WITHOUT an address. */
const demoOmitsAddress = () => $('fSeedBug').checked;

/**
 * Build the exact request body that will be POSTed.
 *
 * SINGLE SOURCE OF TRUTH — this is the one and only place the order payload is
 * assembled, and both the "Continue"/"Place order" gate and the submit call it.
 *
 * Why it exists: the gate used to validate the DOM while placeOrder() built the
 * body from the DOM separately. Two readings of the same fields through two
 * code paths, free to disagree — and they did. Ticking the demo box made the
 * gate return "valid" while the body silently dropped shippingAddress, so the
 * form showed five green "✓ looks good" ticks and the server answered
 * 400 shippingAddress required. A gate that does not inspect the actual payload
 * is not a gate.
 */
function buildOrderPayload() {
  const items = [...cart.entries()].map(([productId, qty]) => ({ productId, qty }));
  const shippingAddress = {
    name: $('fName').value.trim(),
    line1: $('fAddr').value.trim(),
    city: $('fCity').value.trim(),
    postcode: $('fPin').value.trim(),
    phone: $('fPhone').value.trim(),
  };
  return {
    items,
    // The CODE, never an amount — the server recomputes the discount.
    ...(appliedPromo ? { promoCode: appliedPromo.code } : {}),
    currency,
    card: $('fCard').value,
    // Omitted entirely when the demo box is ticked: the same request a buggy
    // client would send.
    ...(demoOmitsAddress() ? {} : { shippingAddress }),
  };
}

/**
 * Mirror of the order service's validateShipTo() contract.
 *
 * Deliberately checks the PAYLOAD, not the inputs, and deliberately checks the
 * same three fields the server requires — {line1, city, postcode} non-empty.
 * If this ever drifts from services/order/src/index.js the e2e test fails,
 * because that test asserts on a real response rather than on this function.
 */
function payloadAddressAcceptable(payload) {
  const a = payload.shippingAddress;
  if (!a || typeof a !== 'object') return false;
  return [a.line1, a.city, a.postcode].every((x) => typeof x === 'string' && x.trim() !== '');
}

function shippingValid() {
  const v = (id) => $(id).value.trim();
  const checks = {
    fName: [v('fName').length >= 2, 'hName', 'enter your full name'],
    fAddr: [v('fAddr').length >= 4, 'hAddr', 'enter a street address'],
    fCity: [v('fCity').length >= 2, 'hCity', 'enter a city'],
    fPin: [/^[0-9]{4,6}$/.test(v('fPin')), 'hPin', '4–6 digit PIN/ZIP'],
    fPhone: [/^[0-9]{10}$/.test(v('fPhone')), 'hPhone', '10 digit phone number'],
  };
  let allOk = true;
  for (const [id, [ok, hintId, msg]] of Object.entries(checks)) {
    // In demo mode these values are about to be thrown away, so showing a
    // green tick beside them would be a lie. Clear the per-field state and let
    // the banner speak instead.
    if (demoOmitsAddress()) {
      $(id).classList.remove('valid', 'invalid');
      $(checks[id][1]).textContent = '';
      $(checks[id][1]).className = 'field-hint';
      continue;
    }
    setField(id, hintId, ok, msg);
    if (!ok || !v(id)) allOk = false;
  }

  // The demo path deliberately submits a request the server will reject, so it
  // must be allowed THROUGH the gate — but it is announced, not silent.
  if (demoOmitsAddress()) return true;
  // Otherwise the gate asks the same question the server will ask, of the same
  // object the server will receive.
  return allOk && payloadAddressAcceptable(buildOrderPayload());
}

/**
 * Keep the UI honest about what will actually be sent.
 * Called whenever the demo switch changes or a step is entered.
 */
function syncDemoNotice() {
  const on = demoOmitsAddress();
  // Disable the address inputs: a field that cannot affect the request should
  // not accept typing as though it could.
  for (const id of ['fName', 'fAddr', 'fCity', 'fPin', 'fPhone']) {
    $(id).disabled = on;
    $(id).closest('.field').classList.toggle('disabled', on);
  }
  const msg = 'This order will be sent with <b>no shipping address</b> — anything typed above is discarded.';
  $('shipNotice').innerHTML = on ? msg : '';
  $('shipNotice').hidden = !on;
  // The same warning on the payment step, because that is where "Place order"
  // lives and where the surprise happened.
  $('payNotice').innerHTML = on ? msg : '';
  $('payNotice').hidden = !on;
}

/** Luhn check — catches a mistyped digit that a length check would pass. */
function luhnOk(pan) {
  let sum = 0;
  let dbl = false;
  for (let i = pan.length - 1; i >= 0; i--) {
    let d = Number(pan[i]);
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function expiryOk(exp) {
  const m = /^(0[1-9]|1[0-2])\/([0-9]{2})$/.exec(exp);
  if (!m) return false;
  // Reject a correctly-formatted date that has already passed.
  const now = new Date();
  const year = 2000 + Number(m[2]);
  const month = Number(m[1]);
  const end = new Date(year, month, 1); // first day AFTER the expiry month
  return end > now;
}

function paymentValid() {
  const pan = $('fCard').value.replace(/[\s-]/g, '');
  const exp = $('fExp').value.trim();
  const cvv = $('fCvv').value.trim();
  const okCard = /^[0-9]{13,19}$/.test(pan) && luhnOk(pan);
  const okExp = expiryOk(exp);
  const okCvv = /^[0-9]{3,4}$/.test(cvv);
  setField('fCard', 'hCard', okCard, /^[0-9]+$/.test(pan) ? 'card number fails the checksum' : '13–19 digit card number');
  setField('fExp', 'hExp', okExp, /^\d\d\/\d\d$/.test(exp) ? 'card has expired' : 'MM/YY format');
  setField('fCvv', 'hCvv', okCvv, '3–4 digit CVV');
  return okCard && okExp && okCvv && pan && exp && cvv;
}

function refreshGate() {
  // While an order is in flight nothing may re-enable the submit button: the
  // card fields and the test-card buttons all call this on input.
  if (placing) {
    if (step === 'payment') $('nextBtn').disabled = true;
    return;
  }
  if (step === 'shipping') $('nextBtn').disabled = !shippingValid();
  if (step === 'payment') $('nextBtn').disabled = !paymentValid();
}

// ---------------------------------------------------------------------------
// Drawer step machine
// ---------------------------------------------------------------------------
const STEPS = ['cart', 'shipping', 'payment', 'confirm'];
const VIEW = { cart: 'viewCart', shipping: 'viewShipping', payment: 'viewPayment', confirm: 'viewConfirm' };
let step = 'cart';

function openDrawer() {
  $('drawer').classList.add('open');
  $('drawer').inert = false; // closed drawer is inert: nothing inside can take focus
  $('scrim').classList.add('open');
  setStep('cart');
  // Pick up stock bought by anyone else since the page loaded.
  refreshStock().catch(() => {});
}
function closeDrawer() {
  $('drawer').classList.remove('open');
  $('drawer').inert = true;
  $('scrim').classList.remove('open');
}

function setStep(s) {
  step = s;
  Object.values(VIEW).forEach((id) => ($(id).hidden = true));
  $(VIEW[s]).hidden = false;
  document.querySelectorAll('.step-dot').forEach((d) => {
    d.classList.remove('active', 'done');
    const i = STEPS.indexOf(d.dataset.s);
    const cur = STEPS.indexOf(s);
    if (i < cur) d.classList.add('done');
    else if (i === cur) d.classList.add('active');
  });

  const titles = { cart: 'Your cart', shipping: 'Shipping details', payment: 'Payment', confirm: 'Order confirmed' };
  $('drawerTitle').textContent = titles[s];
  const back = $('backBtn');
  const next = $('nextBtn');
  $('kiraSlot').innerHTML = '';

  if (s === 'cart') {
    renderCart();
    back.hidden = true;
    next.hidden = false;
    next.textContent = 'Checkout';
    next.disabled = cart.size === 0;
    $('drawerFoot').hidden = false;
  } else if (s === 'shipping') {
    back.hidden = false;
    next.hidden = false;
    next.textContent = 'Continue';
    $('drawerFoot').hidden = false;
    syncDemoNotice();
    refreshGate();
  } else if (s === 'payment') {
    back.hidden = false;
    next.hidden = false;
    next.textContent = 'Place order';
    $('drawerFoot').hidden = false;
    syncDemoNotice();
    refreshGate();
  } else {
    // Confirmed: the order is final, so there is nothing to go Back to and no
    // second order to place. One way out.
    back.hidden = true;
    next.hidden = false;
    next.disabled = false;
    next.textContent = 'Continue shopping';
    $('drawerFoot').hidden = false;
  }
}

// ---------------------------------------------------------------------------
// Checkout — the real call
// ---------------------------------------------------------------------------
/**
 * True while POST /orders is in flight. Guards every path that could submit a
 * second time: a fast double click, refreshGate() re-enabling the button on a
 * card-field input, or Back → Continue → Place order during the request.
 */
let placing = false;

/**
 * Idempotency key for the current checkout attempt. Reused for every retry of
 * the same cart until an order succeeds, then discarded. The order service only
 * remembers SUCCESSFUL orders under a key, so retrying after a decline with a
 * different card still goes through; a duplicate submit of an order that did
 * succeed gets the original order back instead of a second one.
 */
let checkoutKey = null;
const newCheckoutKey = () =>
  globalThis.crypto?.randomUUID?.() ?? `ck-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

async function placeOrder() {
  if (placing) return;
  const next = $('nextBtn');
  const back = $('backBtn');
  // The SAME object the gate inspected. Built once, here, by one function.
  const body = buildOrderPayload();
  if (!body.items.length) return;

  placing = true;
  checkoutKey ??= newCheckoutKey();
  next.disabled = true;
  back.disabled = true;
  next.textContent = 'Placing order…';
  $('kiraSlot').innerHTML = '';

  try {
    const session = await getSession();
    const res = await api('/orders', { method: 'POST', body, token: session.token, idempotencyKey: checkoutKey });

    if (!res.ok) {
      showKira(res);
      if (res.status === 409) {
        // The server refused for stock. Re-read it and cap the cart so the
        // shopper sees exactly which line changed when they go back.
        const id = Number(/product (\d+)/.exec(res.data?.error ?? '')?.[1]);
        await refreshStock();
        const p = productById(id);
        if (p && cart.has(id) && !stockNotes.has(id)) {
          stockNotes.set(id, p.stock > 0 ? `Only ${p.stock} in stock.` : 'Sold out.');
        }
      }
      return;
    }
    // The order exists. Clear the cart BEFORE the read-back, so no path back
    // to the payment step can find a full cart and submit it again.
    checkoutKey = null;
    cart.clear();
    stockNotes.clear();
    appliedPromo = null;
    // Reset the demo switch after a completed order. Left sticky, one
    // experiment with it silently poisons every subsequent checkout in the
    // session — which is how the original report happened.
    $('fSeedBug').checked = false;
    syncDemoNotice();
    updateBadges();
    placing = false;
    await showConfirmation(res.data.id, session.token);
    await Promise.all([loadProducts(), loadOrders()]); // stock and history both changed
  } catch (err) {
    showKira({ status: 0, data: { error: err.message } });
  } finally {
    placing = false;
    back.disabled = false;
    // Only restore the submit button if we are still on the payment step; on
    // the confirmation step setStep() has already turned it into "Continue shopping".
    if (step === 'payment') {
      next.textContent = 'Place order';
      refreshGate();
    }
  }
}

/**
 * The checkout assistant.
 *
 * Same Root cause / Evidence / Fix / Prevention shape as the ops-dashboard
 * Kira, and — importantly — the same commitment: the Evidence block prints the
 * VERBATIM backend response, status code and body. The narrative around it is
 * written per failure kind, but the reader can always check it against what the
 * server actually said.
 *
 * It is NOT generated by the Kira LLM: no model is called from the storefront.
 * The card says so on screen, so nobody mistakes it for live diagnosis.
 */
function showKira(res) {
  const { status, data } = res;
  const raw = `HTTP ${status || '(network error)'}\n${data ? JSON.stringify(data, null, 2) : '(empty body)'}`;
  let diagnosis;

  if (status === 402) {
    diagnosis = {
      root: `The card issuer declined the charge. Card ending ${esc(data.card_last4 ?? '????')} is a standard test card reserved for simulating a generic decline.`,
      evidence: `The order service returned <b>402 Payment Required</b> with <code>decline_code: ${esc(data.decline_code ?? 'unknown')}</code>. No money moved, and the reserved stock was released back to the product service.`,
      fix: 'Use a different card. The test card ending 4242 is reserved for simulating an approval.',
      prevention:
        'Run a zero-amount authorization before collecting the rest of the checkout, so a declining card surfaces before the customer has filled in everything else.',
      cta: 'Use the approving test card',
      action: () => $('approveCard').click(),
    };
  } else if (status === 500) {
    diagnosis = {
      root: 'The order service threw an unhandled exception while building the shipping address, because the request carried none.',
      evidence: `A genuine <b>500</b> with <code>request_id ${esc(data?.request_id ?? 'n/a')}</code> — searchable in Loki and via Kira's <code>fetch_logs</code> in the ops dashboard, where the stack trace points at <code>buildShipTo</code>.`,
      fix: 'Untick the demo box and supply a shipping address. The healthy code path rejects the same request with a 400 instead of crashing.',
      prevention:
        'Validate the address before dereferencing it, and add a test covering an order with no address on file — the exact case this refactor dropped.',
      cta: 'Go back and add an address',
      action: () => {
        $('fSeedBug').checked = false;
        syncDemoNotice();
        setStep('shipping');
      },
    };
  } else if (status === 409) {
    diagnosis = {
      root: 'One of the items in the cart no longer has enough stock.',
      evidence: `The product service refused the reservation with <b>409</b>: <code>${esc(data?.error ?? '')}</code>. Stock is checked and decremented in a single atomic statement, so two shoppers cannot both take the last one.`,
      fix: 'Reduce the quantity, or remove the item and re-add it to pick up the current stock level.',
      prevention: 'Re-read stock when the cart is opened, and show a live count on the product card.',
      cta: 'Back to cart',
      action: () => setStep('cart'),
    };
  } else {
    diagnosis = {
      root: `The order was rejected with HTTP ${status || 'a network error'}.`,
      evidence: `Response body: <code>${esc(data?.error ?? 'none')}</code>`,
      fix: 'Check the details and try again.',
      prevention: 'Surface the backend message rather than a generic failure, so the cause is actionable.',
      cta: null,
    };
  }

  $('kiraSlot').innerHTML = `
    <div class="kira-card" role="alert">
      <div class="kira-card-head">
        <div class="kira-avatar" aria-hidden="true">K</div>
        <div><b>Kira</b><span>Checkout assistant</span></div>
      </div>
      <div class="kira-source">Explained from the order service's response (built-in template, not the LLM)</div>
      <div class="kira-body">
        <div class="kira-row"><b>Root cause</b> — ${diagnosis.root}</div>
        <div class="kira-row"><b>Evidence</b> — ${diagnosis.evidence}</div>
        <div class="kira-raw">${esc(raw)}</div>
        <div class="kira-row" style="margin-top:10px"><b>Fix</b> — ${diagnosis.fix}</div>
        <div class="kira-row"><b>Prevention</b> — ${diagnosis.prevention}</div>
        ${diagnosis.cta ? `<button class="kira-cta" id="kiraFix">${diagnosis.cta}</button>` : ''}
      </div>
    </div>`;
  if (diagnosis.cta) $('kiraFix').addEventListener('click', diagnosis.action);
}

/**
 * Confirmation reads the order back from the Orders READ service rather than
 * echoing the POST response — proof the write landed and is visible on the read
 * path, which is the CQRS split doing real work.
 */
async function showConfirmation(orderId, token) {
  setStep('confirm');
  $('orderNo').textContent = `Order #${orderId}`;
  const detail = $('confirmDetail');
  detail.innerHTML = '<p style="color:var(--ink-dim);font-size:12.5px">Reading the order back…</p>';

  const res = await api(`/orders/${orderId}`, { token });
  if (!res.ok) {
    detail.innerHTML = `<p style="color:var(--ink-dim);font-size:12.5px">Placed, but the read service returned ${res.status}.</p>`;
    return;
  }
  const o = res.data;
  const lines = (o.items ?? [])
    .map((it) => {
      const p = products.find((x) => x.id === it.product_id);
      return `<div class="confirm-line"><span>${esc(p?.name ?? `Product ${it.product_id}`)} × ${it.qty}</span><span class="muted">${money(
        it.unit_price_cents * it.qty,
      )}</span></div>`;
    })
    .join('');
  const a = o.shipping_address;
  detail.innerHTML = `<div class="confirm-lines">
    ${lines}
    ${Number(o.discount_cents) > 0 ? `<div class="confirm-line"><span class="muted">Discount${o.promo_code ? ` (${esc(o.promo_code)})` : ''}</span><span class="muted">−${money(o.discount_cents)}</span></div>` : ''}
    <div class="confirm-line"><span><b>Charged</b></span><span><b>${chargedMoney(o)}</b></span></div>
    <div class="confirm-line"><span class="muted">Status</span><span class="muted">${esc(o.status)}</span></div>
    ${a ? `<div class="confirm-line"><span class="muted">Ships to</span><span class="muted">${esc([a.line1, a.city, a.postcode].filter(Boolean).join(', '))}</span></div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------------------
// Order history — from the READ service, so it survives a refresh. A failed
// load is SAID, never shown as "No orders yet" (a silent failure is the worst
// kind: the customer thinks their orders are gone).
// ---------------------------------------------------------------------------
async function loadOrders() {
  try {
    const session = await getSession();
    const res = await api('/orders?limit=50', { token: session.token });
    if (res.ok) {
      orders = res.data.orders ?? [];
      ordersError = null;
    } else {
      ordersError = res.status;
    }
  } catch {
    ordersError = 0;
  }
  updateBadges();
}

function timelineMarkup(o) {
  const t = o.timeline;
  if (!t?.steps) return '';
  const terminal = t.steps.some((s) => s.status === 'cancelled' || s.status === 'refunded');
  const at = (iso) => (iso ? `<time datetime="${esc(iso)}">${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>` : '');
  return `<ol class="timeline${terminal ? ' has-terminal' : ''}" aria-label="Order progress">
      ${t.steps.map((s) => `<li class="${s.done ? 'done' : ''}${s.status === 'cancelled' || s.status === 'refunded' ? ' terminal' : ''}">
        ${esc(s.label)}${s.done ? '<span class="sr-only"> (done)</span>' : ''}${at(s.done ? s.at : null)}</li>`).join('')}
    </ol>`;
}

function renderOrders() {
  const list = $('ordersList');
  if (ordersError !== null) {
    list.innerHTML = `<div class="state-box error" role="alert">
        <div class="state-icon" aria-hidden="true">⚠</div>
        <h3>We can't load your orders right now</h3>
        <p>Our team has been alerted. Your orders are safe — this is a display problem, and it usually clears within minutes.</p>
        <button class="btn btn-ghost" id="ordersRetry">Try again</button>
      </div>`;
    $('ordersRetry').addEventListener('click', showOrders);
    return;
  }
  if (!orders.length) {
    list.innerHTML = '<div class="state-box"><div class="state-icon" aria-hidden="true">📦</div><h3>No orders yet</h3><p>When you place an order it will appear here, with its delivery progress.</p></div>';
    return;
  }
  list.innerHTML = orders
    .map((o) => {
      const when = new Date(o.created_at).toLocaleString('en-GB');
      // If the order was charged in a currency other than the one on screen,
      // show BOTH: the historical fact, and today's display value. Silently
      // re-converting would misreport what the customer actually paid.
      const differs = o.currency !== currency;
      return `<div class="order-item">
        <div class="on">Order #${o.id} · ${chargedMoney(o)}</div>
        <div class="om">${when} · ${esc(o.status === 'pending' ? 'placed' : o.status)}${o.promo_code ? ` · ${esc(o.promo_code)}` : ''}</div>
        ${differs ? `<div class="oc">charged in ${esc(o.currency)} at ${Number(o.fx_rate)} per USD — ${money(o.total_cents)} at today's display rate</div>` : ''}
        ${timelineMarkup(o)}
      </div>`;
    })
    .join('') + '<p class="sim-note">Delivery progress is a simulated fulfilment timeline for this demo shop.</p>';
}

async function showOrders() {
  $('ordersList').innerHTML = '<div aria-busy="true">' + '<div class="sk-line skeleton w60"></div><div class="sk-line skeleton w80"></div><div class="sk-btn skeleton"></div>'.repeat(2) + '</div>';
  if (!$('ordersScrim').classList.contains('open')) openModal('ordersScrim');
  await loadOrders();
  renderOrders();
}

// ---------------------------------------------------------------------------
// System status badge — the same health the ops dashboard watches, reduced to
// customer language by the gateway. Polled every 15 s while the tab is visible.
// ---------------------------------------------------------------------------
let lastStatus = null;
async function refreshStatus() {
  let s;
  try {
    const r = await api('/status', { timeoutMs: 5000 });
    s = r.ok ? r.data : null;
  } catch {
    s = null;
  }
  const badge = $('statusBadge');
  const level = s?.level ?? 'unknown';
  badge.dataset.level = level;
  $('statusText').textContent = s
    ? level === 'green' ? 'All systems operational' : level === 'amber' ? 'Some features degraded' : 'Service disruption'
    : 'Status unavailable';
  badge.setAttribute('aria-label', `System status: ${s ? s.message : 'unavailable'}`);
  lastStatus = s;
  if (!$('statusPop').hidden) renderStatusPop();
}
function renderStatusPop() {
  const s = lastStatus;
  $('statusPop').innerHTML = s
    ? `<b>${esc(s.message)}</b><ul>${s.features.map((f) => `<li><span>${esc(f.name)}</span><span class="${f.ok ? 'ok' : 'bad'}">${f.ok ? 'Working' : 'Problem'}</span></li>`).join('')}</ul>
       <p class="small muted">Checked ${new Date(s.checked_at).toLocaleTimeString('en-GB')}</p>`
    : '<b>Status is unavailable right now.</b>';
}
$('statusBadge').addEventListener('click', () => {
  const pop = $('statusPop');
  pop.hidden = !pop.hidden;
  $('statusBadge').setAttribute('aria-expanded', String(!pop.hidden));
  if (!pop.hidden) renderStatusPop();
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#statusPop, #statusBadge')) {
    $('statusPop').hidden = true;
    $('statusBadge').setAttribute('aria-expanded', 'false');
  }
});

// ---------------------------------------------------------------------------
// Account + admin (admin code is only downloaded by an admin)
// ---------------------------------------------------------------------------
async function syncAccount() {
  let s = null;
  try {
    s = await getSession();
  } catch {
    /* offline: stay a guest */
  }
  const signedIn = s && !s.guest;
  $('accountBtn').textContent = signedIn ? 'Sign out' : 'Sign in';
  $('accountBtn').setAttribute('aria-label', signedIn ? `Sign out ${s.email}` : 'Sign in');
  $('adminBtn').hidden = s?.role !== 'admin';
}

$('accountBtn').addEventListener('click', async () => {
  const s = await getSession().catch(() => null);
  if (s && !s.guest) {
    signOut();
    cart.clear();
    orders = [];
    toast('Signed out.');
    await Promise.all([syncAccount(), loadWishlist(), loadOrders()]);
    return;
  }
  $('signinError').textContent = '';
  openModal('signinScrim');
});
$('signinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('siEmail').value.trim();
  const password = $('siPassword').value;
  if (!email || !password) {
    $('signinError').textContent = 'Enter your email and password.';
    return;
  }
  $('signinSubmit').disabled = true;
  try {
    const r = await signIn(email, password);
    if (!r.ok) {
      $('signinError').textContent = r.status === 401 ? 'Email or password is incorrect.' : `Sign-in failed (${r.status}).`;
      return;
    }
    $('siPassword').value = '';
    closeModal('signinScrim');
    toast(r.data.role === 'admin' ? 'Signed in — admin tools are available.' : 'Signed in.');
    await Promise.all([syncAccount(), loadWishlist(), loadOrders()]);
  } catch {
    $('signinError').textContent = 'Could not reach the shop — please try again.';
  } finally {
    $('signinSubmit').disabled = false;
  }
});
$('signinClose').addEventListener('click', () => closeModal('signinScrim'));

let adminModule = null;
$('adminBtn').addEventListener('click', async () => {
  openModal('adminScrim');
  $('adminRoot').innerHTML = '<div class="sk-line skeleton w60"></div><div class="sk-btn skeleton"></div>';
  try {
    // Code-split: only an admin ever downloads this. Versioned URL = cacheable forever.
    const v = window.ARBOR_ASSETS?.['/admin.js'];
    adminModule ??= await import(`/admin.js${v ? `?v=${v}` : ''}`);
    const s = await getSession();
    await adminModule.mount($('adminRoot'), {
      api, token: s.token, esc, money, products: () => products, toast,
      onStockChange: async () => {
        await loadProducts();
      },
    });
  } catch (err) {
    $('adminRoot').innerHTML = `<div class="state-box error" role="alert"><h3>Admin tools could not load</h3><p>${esc(err.message)}</p></div>`;
  }
});
$('adminClose').addEventListener('click', () => closeModal('adminScrim'));

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
$('grid').addEventListener('click', (e) => {
  const wish = e.target.closest('[data-wish]');
  if (wish) {
    e.stopPropagation();
    toggleWish(wish.dataset.wish);
    return;
  }
  const add = e.target.closest('.card-add');
  if (add && !add.disabled) {
    addToCart(add.dataset.id);
    return;
  }
  const qv = e.target.closest('[data-qv]');
  if (qv) openQuickView(qv.dataset.qv);
});

$('navTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.navtab');
  if (btn) setCategory(btn.dataset.cat);
});
$('catTiles').addEventListener('click', (e) => {
  const tile = e.target.closest('.cat-tile');
  if (!tile) return;
  setCategory(filters.category === tile.dataset.cat ? 'all' : tile.dataset.cat);
  $('shop').focus({ preventScroll: true });
  $('shop').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('searchInput').addEventListener('input', (e) => {
  filters.q = e.target.value;
  syncClearButton();
  if (filters.category === 'wishlist') setCategory('all');
  else searchSoon();
});
$('sortSelect').addEventListener('change', (e) => {
  filters.sort = e.target.value;
  runSearch();
});
$('minPrice').addEventListener('input', (e) => {
  filters.minPrice = e.target.value;
  syncClearButton();
  searchSoon();
});
$('maxPrice').addEventListener('input', (e) => {
  filters.maxPrice = e.target.value;
  syncClearButton();
  searchSoon();
});
$('inStock').addEventListener('change', (e) => {
  filters.inStock = e.target.checked;
  syncClearButton();
  runSearch();
});
$('minRating').addEventListener('change', (e) => {
  filters.minRating = e.target.value;
  syncClearButton();
  runSearch();
});
$('clearFilters').addEventListener('click', clearFilters);

$('cartList').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-d]');
  if (!b) return;
  const id = Number(b.dataset.id);
  const p = productById(id);
  // Never above live stock, even if the button state is somehow stale.
  const n = Math.min((cart.get(id) ?? 0) + Number(b.dataset.d), p ? p.stock : Infinity);
  stockNotes.delete(id); // the shopper has acted on the note
  if (n <= 0) cart.delete(id);
  else cart.set(id, n);
  updateBadges();
  renderCart();
});

$('cartBtn').addEventListener('click', openDrawer);
$('closeDrawer').addEventListener('click', closeDrawer);
$('scrim').addEventListener('click', closeDrawer);
$('backBtn').addEventListener('click', () => {
  const i = STEPS.indexOf(step);
  if (i > 0) setStep(STEPS[i - 1]);
});
$('nextBtn').addEventListener('click', () => {
  if (step === 'cart') setStep('shipping');
  else if (step === 'shipping') setStep('payment');
  else if (step === 'payment') placeOrder();
  else if (step === 'confirm') closeDrawer();
});

['fName', 'fAddr', 'fCity', 'fPin', 'fPhone'].forEach((id) => $(id).addEventListener('input', refreshGate));
['fCard', 'fExp', 'fCvv'].forEach((id) => $(id).addEventListener('input', refreshGate));
$('fSeedBug').addEventListener('change', () => {
  syncDemoNotice();
  refreshGate();
});

const fillCard = (pan) => {
  $('fCard').value = pan;
  $('fExp').value = '12/30';
  $('fCvv').value = '123';
  refreshGate();
};
$('declineCard').addEventListener('click', () => fillCard('4000 0000 0000 0002'));
$('approveCard').addEventListener('click', () => fillCard('4242 4242 4242 4242'));

// Product page
$('qvClose').addEventListener('click', closeQv);
$('qvScrim').addEventListener('click', (e) => {
  if (e.target.id === 'qvScrim') closeQv();
  const open = e.target.closest('[data-open]');
  if (open) openQuickView(open.dataset.open);
});
$('qvWish').addEventListener('click', () => toggleWish(qvCurrent));
$('qvAdd').addEventListener('click', () => {
  // Stay open on failure so the stock message in the modal is actually seen.
  if (addToCart(qvCurrent)) closeQv();
});
$('qvThumbs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-name]');
  if (b) setGalleryImage(productById(qvCurrent), b.dataset.name);
});
// Zoom: click / Enter toggles a 2.2x view centred on the pointer.
const qvVis = $('qvVisual');
qvVis.tabIndex = 0;
qvVis.setAttribute('role', 'button');
qvVis.setAttribute('aria-label', 'Zoom image');
const toggleZoom = (e) => {
  const on = !qvVis.classList.contains('zoomed');
  if (on && e?.clientX !== undefined) {
    const r = qvVis.getBoundingClientRect();
    qvVis.style.setProperty('--zx', `${((e.clientX - r.left) / r.width) * 100}%`);
    qvVis.style.setProperty('--zy', `${((e.clientY - r.top) / r.height) * 100}%`);
  }
  qvVis.classList.toggle('zoomed', on);
  qvVis.setAttribute('aria-pressed', String(on));
};
qvVis.addEventListener('click', toggleZoom);
qvVis.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    toggleZoom();
  }
});
qvVis.addEventListener('mousemove', (e) => {
  if (!qvVis.classList.contains('zoomed')) return;
  const r = qvVis.getBoundingClientRect();
  qvVis.style.setProperty('--zx', `${((e.clientX - r.left) / r.width) * 100}%`);
  qvVis.style.setProperty('--zy', `${((e.clientY - r.top) / r.height) * 100}%`);
});

$('wishBtn').addEventListener('click', () => {
  setCategory('wishlist');
  $('shop').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('ordersBtn').addEventListener('click', showOrders);
$('ordersClose').addEventListener('click', () => closeModal('ordersScrim'));
['ordersScrim', 'signinScrim', 'adminScrim'].forEach((id) => $(id).addEventListener('click', (e) => {
  if (e.target.id === id) closeModal(id);
}));

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('statusPop').hidden) {
    $('statusPop').hidden = true;
    $('statusBadge').setAttribute('aria-expanded', 'false');
    return;
  }
  const top = openStack.at(-1);
  if (top) {
    if (top.scrimId === 'qvScrim') closeQv();
    else closeModal(top.scrimId);
    return;
  }
  closeDrawer();
});

// Currency: a DISPLAY toggle. It never rewrites an order's recorded amount.
$('currencyToggle').addEventListener('click', (e) => {
  const btn = e.target.closest('.cur-btn');
  if (!btn) return;
  currency = btn.dataset.cur;
  storage.set('arbor-currency', currency);
  document.querySelectorAll('.cur-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.cur === currency);
    b.setAttribute('aria-pressed', String(b.dataset.cur === currency));
  });
  renderGrid();
  if ($('drawer').classList.contains('open') && step === 'cart') renderCart();
  if ($('qvScrim').classList.contains('open') && qvCurrent) $('qvPrice').textContent = money(productById(qvCurrent).price_cents);
  if ($('ordersScrim').classList.contains('open')) renderOrders();
  if (filters.minPrice !== '' || filters.maxPrice !== '') runSearch(); // the typed bounds are in the display currency
});

// Theme: explicit choice wins, then the OS preference (handled in CSS).
const storedTheme = storage.get('arbor-theme');
if (storedTheme) document.documentElement.dataset.theme = storedTheme;
$('themeBtn').addEventListener('click', () => {
  const root = document.documentElement;
  const isDark =
    root.dataset.theme === 'dark' ||
    (!root.dataset.theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
  root.dataset.theme = isDark ? 'light' : 'dark';
  storage.set('arbor-theme', root.dataset.theme);
});

const dash = new URLSearchParams(location.search).get('dashboard');
if (dash) $('systemLink').href = dash;

// ---- boot ----
document.querySelectorAll('.cur-btn').forEach((b) => {
  b.classList.toggle('active', b.dataset.cur === currency);
  b.setAttribute('aria-pressed', String(b.dataset.cur === currency));
});
renderGrid(); // skeletons immediately, same size as the cards (no layout shift)
imageManifest = await fetch('/images/manifest.json')
  .then((r) => (r.ok ? r.json() : { images: {} }))
  .catch(() => ({ images: {} }));
await loadProducts();
api('/promo-codes')
  .then((r) => {
    if (r.ok) promoCodeHints = r.data.codes ?? [];
  })
  .catch(() => {});
loadOrders();
loadWishlist();
syncAccount();
refreshStatus();
setInterval(() => {
  if (document.visibilityState === 'visible') refreshStatus();
}, 15000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshStatus();
});
