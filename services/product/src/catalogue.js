/**
 * Server-side search, filter and sort for GET /products.
 *
 * Pure: turns the query string into ONE parameterised SQL statement. Every
 * user value is a bind parameter ($n) - never concatenated - and the ORDER BY
 * comes from a fixed allow-list, so neither can inject SQL.
 *
 * With no parameters the statement is exactly the old one (all rows, ORDER BY
 * id), so existing callers (scripts/traffic.sh, the eval harness, the e2e
 * tests) see no change.
 */
export const COLUMNS = 'id, sku, name, category, description, rating, review_count, price_cents, stock';

const SORTS = {
  featured: 'id',
  'price-asc': 'price_cents ASC, id',
  'price-desc': 'price_cents DESC, id',
  rating: 'rating DESC, review_count DESC, id',
  name: 'name ASC, id',
};
export const SORT_KEYS = Object.keys(SORTS);

const int = (v) => {
  const n = Number(v);
  return v === undefined || v === '' || !Number.isFinite(n) ? null : Math.max(0, Math.round(n));
};

/** Parse + validate the query string. Unknown or junk values are ignored, not errors. */
export function parseFilters(q = {}) {
  const text = typeof q.q === 'string' ? q.q.trim().slice(0, 80) : '';
  const category = typeof q.category === 'string' && /^[a-z-]{1,30}$/.test(q.category) && q.category !== 'all' ? q.category : null;
  let minPrice = int(q.minPrice);
  let maxPrice = int(q.maxPrice);
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) [minPrice, maxPrice] = [maxPrice, minPrice];
  const minRating = q.minRating === undefined ? null : Math.min(5, Math.max(0, Number(q.minRating) || 0)) || null;
  const inStock = q.inStock === '1' || q.inStock === 'true';
  const sort = SORT_KEYS.includes(q.sort) ? q.sort : 'featured';
  return { text, category, minPrice, maxPrice, minRating, inStock, sort };
}

/** -> { sql, params } */
export function buildQuery(filters) {
  const where = [];
  const params = [];
  const p = (v) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (filters.text) {
    // Escape LIKE wildcards so "50%" searches for the text "50%".
    const like = `%${filters.text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const ph = p(like);
    where.push(`(name ILIKE ${ph} OR description ILIKE ${ph} OR category ILIKE ${ph})`);
  }
  if (filters.category) where.push(`category = ${p(filters.category)}`);
  if (filters.minPrice !== null) where.push(`price_cents >= ${p(filters.minPrice)}`);
  if (filters.maxPrice !== null) where.push(`price_cents <= ${p(filters.maxPrice)}`);
  if (filters.minRating !== null) where.push(`rating >= ${p(filters.minRating)}`);
  if (filters.inStock) where.push('stock > 0');
  const sql = `SELECT ${COLUMNS} FROM products${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${SORTS[filters.sort]}`;
  return { sql, params };
}

/**
 * Live rating = seeded catalogue rating blended with real verified reviews:
 *   (base_rating * base_count + sum_of_review_stars) / (base_count + reviews)
 * The seed is kept separately (base_*) so recomputing never compounds.
 */
export function blendedRating({ baseRating, baseCount, reviewSum, reviewCount }) {
  const n = Number(baseCount) + Number(reviewCount);
  if (n <= 0) return { rating: 0, review_count: 0 };
  const avg = (Number(baseRating) * Number(baseCount) + Number(reviewSum)) / n;
  return { rating: Math.round(Math.min(5, Math.max(0, avg)) * 10) / 10, review_count: n };
}
