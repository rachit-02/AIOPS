/**
 * Arbor+ end-to-end: the whole customer and admin journey in a real browser
 * against a real stack (same rules as checkout.e2e.test.js: fails loudly if the
 * stack is unreachable, asserts on real responses).
 *
 *   BASE=http://localhost:8090 npm test --prefix services/frontend
 *
 * Needs the demo admin from db/init/02-arbor-plus.sql (admin@arbor.local).
 */
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:8087';
const ADMIN = { email: 'admin@arbor.local', password: 'arbor-admin-dev' };
const ADDRESS = { fName: 'Test Shopper', fAddr: '12 Mill Lane', fCity: 'Pune', fPin: '411001', fPhone: '9876543210' };

let browser;
before(async () => {
  const res = await fetch(`${BASE}/api/products`).catch((err) => {
    throw new Error(`stack unreachable at ${BASE} (${err.message})`);
  });
  assert.equal(res.status, 200);
  browser = await chromium.launch();
});
after(async () => browser?.close());

/** A page that records console errors and failed requests (excluding expected 4xx API answers). */
async function newPage(opts = {}) {
  const page = await browser.newPage(opts);
  page.errors = [];
  page.on('console', (m) => {
    // A failed request also logs "Failed to load resource" - expected 402/403/409 API answers are the point of some tests.
    if (m.type() === 'error' && !/Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) page.errors.push(m.text());
  });
  page.on('pageerror', (e) => page.errors.push(String(e)));
  await page.goto(BASE);
  await page.waitForSelector('.card-add:not([disabled])');
  // The guest session is created in the background; tests that read it need it first.
  await page.waitForFunction(() => localStorage.getItem('arbor-session'));
  return page;
}

async function checkoutWith(page, { card = 'approve', promo = null } = {}) {
  await page.locator('.card-add:not([disabled])').first().click();
  await page.waitForSelector('#drawer.open');
  if (promo) {
    await page.fill('#promoInput', promo);
    await page.click('#promoApply');
    await page.waitForSelector('#promoHint.ok');
  }
  await page.click('#nextBtn');
  for (const [id, v] of Object.entries(ADDRESS)) await page.fill(`#${id}`, v);
  await page.click('#nextBtn');
  await page.click(card === 'decline' ? '#declineCard' : '#approveCard');
  const resp = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders');
  await page.click('#nextBtn');
  return resp;
}

describe('catalogue', () => {
  test('server-side search, category, price, in-stock and sort; result count; clear', async () => {
    const page = await newPage();
    const search = page.waitForResponse((r) => r.url().includes('/api/products?q=linen'));
    await page.fill('#searchInput', 'linen');
    await search;
    await page.waitForFunction(() => document.querySelectorAll('#grid .card:not(.is-skeleton)').length === 2);
    assert.match(await page.textContent('#resultCount'), /2 products match/);

    await page.click('#clearFilters');
    await page.click('.navtab[data-cat="home"]');
    await page.fill('#maxPrice', '30');
    await page.check('#inStock');
    await page.selectOption('#sortSelect', 'price-asc');
    await page.waitForResponse((r) => /category=home.*maxPrice=3000.*inStock=1.*sort=price-asc/.test(r.url()));
    const prices = await page.$$eval('#grid .card-price', (els) => els.map((e) => Number(e.textContent.replace(/[^0-9.]/g, ''))));
    assert.ok(prices.length > 0);
    assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
    assert.ok(prices.every((p) => p <= 30));
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test('product page: stock indicator, delivery estimate, zoom, recommendations, wishlist', async () => {
    const page = await newPage();
    await page.locator('.card-name button').first().click();
    await page.waitForSelector('#qvScrim.open');
    assert.match(await page.textContent('#qvStock'), /In stock|Only \d+ left|Out of stock/);
    assert.match(await page.textContent('#qvDelivery'), /Estimated delivery .+ – .+/);
    await page.click('#qvVisual');
    assert.equal(await page.getAttribute('#qvVisual', 'aria-pressed'), 'true');
    await page.waitForFunction(() => document.querySelectorAll('#alsoGrid .mini-card[data-open]').length > 0);
    assert.match(await page.textContent('#alsoTitle'), /Customers also bought|Popular in|You might also like/);

    const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/api/users/me/wishlist/'));
    await page.click('#qvWish');
    assert.equal((await saved).status(), 204);
    assert.equal(await page.getAttribute('#qvWish', 'aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    // Server-side: survives a reload.
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#wishCount') && !document.querySelector('#wishCount').hidden);
    await page.click('#wishBtn');
    await page.waitForFunction(() => /saved item/.test(document.querySelector('#resultCount').textContent));
    assert.equal(await page.locator('#grid .card').count(), 1);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
});

describe('checkout journey', () => {
  test('WELCOME10 in INR with 4242 succeeds; order history shows it with a moving timeline; review as a verified buyer', async () => {
    const page = await newPage();
    await page.click('.cur-btn[data-cur="INR"]');
    assert.match(await page.locator('.card-price').first().textContent(), /₹/);
    const res = await checkoutWith(page, { promo: 'WELCOME10' });
    assert.equal(res.status(), 201);
    const order = await res.json();
    assert.equal(order.currency, 'INR');
    assert.ok(order.discount_cents > 0, 'WELCOME10 applied by the server');
    await page.waitForSelector('#orderNo');
    await page.click('#nextBtn'); // continue shopping

    await page.click('#ordersBtn');
    await page.waitForSelector('#ordersList .order-item');
    assert.match(await page.textContent('#ordersList'), new RegExp(`Order #${order.id}\\b`));
    assert.match(await page.textContent('#ordersList'), /simulated fulfilment timeline/);
    // The simulated worker moves Placed -> Paid within ~15 s (5 s + one 10 s tick).
    await page.waitForFunction(async (id) => {
      const s = JSON.parse(localStorage.getItem('arbor-session'));
      const r = await fetch(`/api/orders/${id}`, { headers: { authorization: `Bearer ${s.token}` } });
      const o = await r.json();
      return o.timeline.steps.find((x) => x.status === 'paid').done;
    }, order.id, { timeout: 40000, polling: 2000 });
    await page.click('#ordersClose');

    // Review the product just bought.
    const pid = order.items[0].productId;
    await page.evaluate((id) => document.querySelector(`.card-name button[data-qv="${id}"]`)?.click(), pid);
    await page.waitForSelector('#reviewForm');
    await page.click('label[for="rs5"]');
    await page.fill('#rvTitle', 'Lovely');
    const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes(`/api/products/${pid}/reviews`));
    await page.click('#reviewForm button[type="submit"]');
    assert.equal((await posted).status(), 201);
    await page.waitForFunction(() => /Verified buyers/.test(document.querySelector('#reviewsBox').textContent));
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test('decline card: real 402 with the explanation; non-buyer cannot review', async () => {
    const page = await newPage();
    const res = await checkoutWith(page, { card: 'decline' });
    assert.equal(res.status(), 402);
    await page.waitForSelector('.kira-raw');
    assert.match(await page.textContent('.kira-raw'), /HTTP 402/);
    await page.click('#closeDrawer');
    await page.locator('.card-name button').last().click();
    await page.waitForFunction(() => /Only customers who have bought/.test(document.querySelector('#reviewsBox').textContent));
    assert.deepEqual(page.errors, []);
    await page.close();
  });
});

describe('admin', () => {
  test('customers get 403 from admin APIs; admin signs in, sees stats, restocks and refunds', async () => {
    const page = await newPage();
    const forbidden = await page.evaluate(async () => {
      const s = JSON.parse(localStorage.getItem('arbor-session'));
      return (await fetch('/api/admin/stats', { headers: { authorization: `Bearer ${s.token}` } })).status;
    });
    assert.equal(forbidden, 403);
    assert.equal(await page.isVisible('#adminBtn'), false);

    // Place an order to refund later, as the guest.
    const placed = await (await checkoutWith(page)).json();
    await page.click('#nextBtn');

    await page.click('#accountBtn');
    await page.fill('#siEmail', ADMIN.email);
    await page.fill('#siPassword', ADMIN.password);
    await page.click('#signinSubmit');
    await page.waitForSelector('#adminBtn:not([hidden])');
    const adminJs = page.waitForResponse((r) => new URL(r.url()).pathname === '/admin.js');
    await page.click('#adminBtn');
    assert.equal((await adminJs).status(), 200, 'admin code is fetched only now (code-split)');
    await page.waitForSelector('#adminPane .chart');

    await page.click('.admin-tabs [data-tab="stock"]');
    const before = Number(await page.locator('#adminPane tbody tr td[id^="stk-"]').first().textContent());
    const id = (await page.locator('#adminPane [data-restock]').first().getAttribute('data-restock'));
    await page.fill(`#rq-${id}`, '3');
    const restock = page.waitForResponse((r) => r.url().includes(`/api/admin/products/${id}/restock`));
    await page.click(`[data-restock="${id}"]`);
    assert.equal((await restock).status(), 200);
    await page.waitForFunction(([i, b]) => Number(document.querySelector(`#stk-${i}`).textContent) === b + 3, [id, before]);

    await page.click('.admin-tabs [data-tab="orders"]');
    await page.waitForSelector(`[data-refund="${placed.id}"]`);
    page.once('dialog', (d) => d.accept());
    const refund = page.waitForResponse((r) => r.url().includes(`/api/admin/orders/${placed.id}/refund`));
    await page.click(`[data-refund="${placed.id}"]`);
    assert.equal((await refund).status(), 200);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
});

describe('phone width', () => {
  test('390 px: two-column grid, no horizontal scroll, drawer and product page usable', async () => {
    const page = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const { cols, overflow } = await page.evaluate(() => ({
      cols: getComputedStyle(document.querySelector('#grid')).gridTemplateColumns.split(' ').length,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.equal(cols, 2);
    assert.ok(overflow <= 0, `page scrolls sideways by ${overflow}px`);
    await page.locator('.card-name button').first().click();
    await page.waitForSelector('#qvScrim.open');
    assert.ok(await page.isVisible('#qvAdd'));
    await page.click('#qvAdd');
    await page.waitForSelector('#drawer.open');
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test('order history failure is shown as a friendly error, never as "No orders yet"', async () => {
    const page = await newPage();
    await page.route('**/api/orders?limit=50', (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"bad_gateway"}' }));
    await page.click('#ordersBtn');
    await page.waitForSelector('#ordersList .state-box.error');
    assert.match(await page.textContent('#ordersList'), /We can't load your orders right now/);
    assert.doesNotMatch(await page.textContent('#ordersList'), /No orders yet/);
    await page.close();
  });
});
