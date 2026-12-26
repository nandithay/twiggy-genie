import { randomBytes, randomUUID } from 'node:crypto';
import { db, jsonArray, transaction } from './db.ts';
import { getProfile, hashToken, type Profile, type Diet } from './auth.ts';
import { normalizeAllergen, normalizeAllergens } from './allergens.ts';

export class AppError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}
type RestaurantRow = { id: string; name: string; city: string; cuisine: string; rating: number; lat: number; lng: number; is_open: number };
type DishRow = { id: string; restaurant_id: string; name: string; price_paise: number; is_veg: number; is_jain: number; egg_only: number; spice: number; allergens: string | null; prep_minutes: number; available: number; rating: number };
type CartRow = { user_id: string; restaurant_id: string | null; version: number; excluded_allergens: string; requested_diet: Diet | null };
type CartItemRow = DishRow & { quantity: number };
type SafetyProfile = Profile & { requested_diet?: Diet };

const cityCenters: Record<string, [number, number]> = {
  bengaluru: [12.9716, 77.5946], bangalore: [12.9716, 77.5946],
  hyderabad: [17.385, 78.4867], mumbai: [19.076, 72.8777],
  delhi: [28.6139, 77.209], chennai: [13.0827, 80.2707], pune: [18.5204, 73.8567]
};
const rupees = (paise: number) => Math.round(paise) / 100;
function distanceKm(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180, dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
function travelMinutes(profile: Profile, restaurant: RestaurantRow): number {
  const origin: [number, number] = profile.lat != null && profile.lng != null
    ? [profile.lat, profile.lng] : cityCenters[profile.city.toLowerCase()] || [restaurant.lat, restaurant.lng];
  return 8 + Math.ceil(distanceKm(origin, [restaurant.lat, restaurant.lng]) * 3);
}
function restaurant(id: string): RestaurantRow {
  const row = db.prepare('SELECT id,name,city,cuisine,rating,lat,lng,is_open FROM restaurants WHERE id=?').get(id) as RestaurantRow | undefined;
  if (!row) throw new AppError('RESTAURANT_NOT_FOUND', 'Restaurant not found', 404);
  return row;
}
function dish(id: string): DishRow {
  const row = db.prepare('SELECT id,restaurant_id,name,price_paise,is_veg,is_jain,egg_only,spice,allergens,prep_minutes,available,rating FROM dishes WHERE id=?').get(id) as DishRow | undefined;
  if (!row) throw new AppError('DISH_NOT_FOUND', 'Dish not found', 404);
  return row;
}
function cartRow(userId: string): CartRow {
  return db.prepare('SELECT * FROM carts WHERE user_id=?').get(userId) as CartRow;
}
function items(userId: string): CartItemRow[] {
  return db.prepare(`SELECT d.id,d.restaurant_id,d.name,d.price_paise,d.is_veg,d.is_jain,d.egg_only,d.spice,d.allergens,d.prep_minutes,d.available,d.rating,ci.quantity
    FROM cart_items ci JOIN dishes d ON d.id=ci.dish_id WHERE ci.user_id=? ORDER BY d.name`).all(userId) as CartItemRow[];
}
function effectiveProfile(userId: string): SafetyProfile {
  const base = getProfile(userId), cart = cartRow(userId);
  return { ...base, allergens: normalizeAllergens([...base.allergens, ...jsonArray(cart.excluded_allergens)]), requested_diet: cart.requested_diet || undefined };
}
function dietAllows(diet: Diet | undefined, item: DishRow): boolean {
  return !diet || diet === 'nonveg' || diet === 'veg' && Boolean(item.is_veg) || diet === 'jain' && Boolean(item.is_veg && item.is_jain) || diet === 'eggetarian' && Boolean(item.is_veg || item.egg_only);
}
function stricterDiet(a: Diet | null | undefined, b: Diet | null | undefined): Diet | undefined {
  const order: Diet[] = ['jain', 'veg', 'eggetarian', 'nonveg'];
  if (!a) return b || undefined;
  if (!b) return a;
  return order[Math.min(order.indexOf(a), order.indexOf(b))];
}
function eligible(profile: SafetyProfile, item: DishRow): { ok: true } | { ok: false; code: string; message: string } {
  if (!dietAllows(profile.diet, item) || !dietAllows(profile.requested_diet, item)) return { ok: false, code: 'DIET_CONFLICT', message: 'Dish conflicts with the diet restrictions' };
  if (profile.allergens.length && item.allergens === null) return { ok: false, code: 'ALLERGEN_UNKNOWN', message: 'Allergen information is unavailable' };
  const conflicts = jsonArray(item.allergens).map(normalizeAllergen).filter(x => profile.allergens.includes(x));
  if (conflicts.length) return { ok: false, code: 'ALLERGEN_CONFLICT', message: `Dish contains ${conflicts.join(', ')}` };
  return { ok: true };
}
function assertEligible(profile: SafetyProfile, item: DishRow): void {
  const result = eligible(profile, item);
  if (!result.ok) throw new AppError(result.code, result.message);
  if (!item.available) throw new AppError('DISH_UNAVAILABLE', 'Dish is unavailable');
  const r = restaurant(item.restaurant_id);
  if (!r.is_open) throw new AppError('RESTAURANT_CLOSED', 'Restaurant is closed');
  if (r.city.toLowerCase() !== profile.city.toLowerCase()) throw new AppError('CITY_MISMATCH', 'Restaurant is outside your city');
}
function publicDish(item: DishRow, profile: SafetyProfile) {
  const safety = eligible(profile, item);
  return { id: item.id, restaurant_id: item.restaurant_id, name: item.name, price: rupees(item.price_paise),
    is_veg: Boolean(item.is_veg), is_jain: Boolean(item.is_jain), egg_only: Boolean(item.egg_only),
    spice: item.spice, rating: item.rating, allergens: item.allergens === null ? null : jsonArray(item.allergens),
    prep_minutes: item.prep_minutes, available: Boolean(item.available), eligible: safety.ok };
}
type FoodCategory = 'chaat' | 'dessert' | 'meal' | 'light';
export function matchesCategory(name: string, category: FoodCategory): boolean {
  const value = name.toLowerCase();
  if (category === 'chaat') return /chaat|pani puri|bhel puri|dahi puri|sev puri|samosa|dabeli|vada pav/.test(value);
  if (category === 'dessert') return /rasmalai|gulab jamun|brownie|custard|kheer|halwa|kulfi|ice cream|chikki|ladoo|jalebi|cake/.test(value);
  if (category === 'light') return /salad|khichdi|idli|upma|sprouts|soup|vada|dosa/.test(value);
  return /biryani|thali|curry|rice|noodles|khichdi|bowl|dosa|paneer|chicken|fish/.test(value);
}
export function searchRestaurants(userId: string, filters: { city?: string; cuisine?: string; veg?: boolean; max_price?: number; min_rating?: number; max_eta?: number; max_spice?: number; query?: string; category?: FoodCategory; exclude_allergens?: string[]; requested_diet?: Diet } = {}) {
  const profile = effectiveProfile(userId);
  profile.allergens = normalizeAllergens([...profile.allergens, ...(filters.exclude_allergens || [])]);
  if (filters.requested_diet) profile.requested_diet = stricterDiet(profile.requested_diet, filters.requested_diet);
  const city = filters.city || profile.city;
  if (city.toLowerCase() !== profile.city.toLowerCase()) throw new AppError('CITY_MISMATCH', 'Search city must match the user profile');
  const restaurants = db.prepare('SELECT id,name,city,cuisine,rating,lat,lng,is_open FROM restaurants WHERE lower(city)=lower(?)').all(city) as RestaurantRow[];
  return restaurants.flatMap(r => {
    if (filters.cuisine && !r.cuisine.toLowerCase().includes(filters.cuisine.toLowerCase())) return [];
    if (filters.min_rating != null && r.rating < filters.min_rating) return [];
    const ds = db.prepare('SELECT id,restaurant_id,name,price_paise,is_veg,is_jain,egg_only,spice,allergens,prep_minutes,available,rating FROM dishes WHERE restaurant_id=?').all(r.id) as DishRow[];
    const matching = ds.filter(d => {
      if (!d.available || !eligible(profile, d).ok) return false;
      if (filters.veg && !d.is_veg) return false;
      if (filters.max_price != null && d.price_paise > filters.max_price * 100) return false;
      if (filters.max_spice != null && d.spice > filters.max_spice) return false;
      if (filters.category && !matchesCategory(d.name, filters.category)) return false;
      if (filters.query && !(d.name + ' ' + r.name + ' ' + r.cuisine).toLowerCase().includes(filters.query.toLowerCase())) return false;
      if (filters.max_eta != null && d.prep_minutes + travelMinutes(profile, r) > filters.max_eta) return false;
      return true;
    });
    if (!matching.length) return [];
    matching.sort((a, b) => b.rating - a.rating || a.prep_minutes - b.prep_minutes || a.price_paise - b.price_paise);
    return [{ id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, is_open: Boolean(r.is_open),
      dishes: matching.slice(0, 5).map(d => ({ ...publicDish(d, profile), eta_minutes: d.prep_minutes + travelMinutes(profile, r) })) }];
  }).sort((a, b) => Number(b.is_open) - Number(a.is_open) || b.rating - a.rating);
}
export function getMenu(userId: string, restaurantId: string) {
  const profile = effectiveProfile(userId), r = restaurant(restaurantId);
  if (r.city.toLowerCase() !== profile.city.toLowerCase()) throw new AppError('CITY_MISMATCH', 'Restaurant is outside your city');
  const ds = db.prepare('SELECT id,restaurant_id,name,price_paise,is_veg,is_jain,egg_only,spice,allergens,prep_minutes,available,rating FROM dishes WHERE restaurant_id=? ORDER BY name').all(r.id) as DishRow[];
  return { restaurant: { id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, is_open: Boolean(r.is_open) },
    dishes: ds.map(d => ({ ...publicDish(d, profile), eta_minutes: d.prep_minutes + travelMinutes(profile, r) })) };
}
export function viewCart(userId: string) {
  const cart = cartRow(userId), profile = effectiveProfile(userId), lines = items(userId);
  const subtotal = lines.reduce((sum, d) => sum + d.price_paise * d.quantity, 0);
  const delivery = lines.length ? 2000 : 0, service = lines.length ? 500 : 0;
  const r = cart.restaurant_id ? restaurant(cart.restaurant_id) : null;
  return { version: cart.version, restaurant: r ? { id: r.id, name: r.name, is_open: Boolean(r.is_open) } : null,
    items: lines.map(d => ({ ...publicDish(d, profile), quantity: d.quantity, line_total: rupees(d.price_paise * d.quantity) })),
    subtotal: rupees(subtotal), delivery_fee: rupees(delivery), service_fee: rupees(service), total: rupees(subtotal + delivery + service),
    budget: rupees(profile.budget_paise), eta_minutes: r ? Math.max(...lines.map(d => d.prep_minutes)) + travelMinutes(profile, r) : null };
}
export function addToCart(userId: string, dishId: string, quantity: number, constraints: { exclude_allergens?: string[]; requested_diet?: Diet } = {}) {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 20) throw new AppError('INVALID_QUANTITY', 'Quantity must be an integer from 0 to 20');
  return transaction(() => {
    const c = cartRow(userId), d = dish(dishId);
    if (constraints.exclude_allergens?.length || constraints.requested_diet) {
      const allergens = normalizeAllergens([...jsonArray(c.excluded_allergens), ...(constraints.exclude_allergens || [])]);
      db.prepare('UPDATE carts SET excluded_allergens=?,requested_diet=? WHERE user_id=?').run(JSON.stringify(allergens), stricterDiet(c.requested_diet, constraints.requested_diet) || null, userId);
      const updatedProfile = effectiveProfile(userId);
      for (const existing of items(userId)) assertEligible(updatedProfile, existing);
    }
    const profile = effectiveProfile(userId);
    if (quantity > 0) {
      assertEligible(profile, d);
      if (c.restaurant_id && c.restaurant_id !== d.restaurant_id) throw new AppError('CART_RESTAURANT_CONFLICT', 'Cart already contains items from another restaurant');
      db.prepare('INSERT INTO cart_items(user_id,dish_id,quantity) VALUES (?,?,?) ON CONFLICT(user_id,dish_id) DO UPDATE SET quantity=excluded.quantity').run(userId, dishId, quantity);
      db.prepare('UPDATE carts SET restaurant_id=?,version=version+1 WHERE user_id=?').run(d.restaurant_id, userId);
    } else {
      db.prepare('DELETE FROM cart_items WHERE user_id=? AND dish_id=?').run(userId, dishId);
      const remaining = db.prepare('SELECT count(*) AS n FROM cart_items WHERE user_id=?').get(userId) as { n: number };
      db.prepare("UPDATE carts SET restaurant_id=?,version=version+1,excluded_allergens=CASE WHEN ?=0 THEN '[]' ELSE excluded_allergens END,requested_diet=CASE WHEN ?=0 THEN NULL ELSE requested_diet END WHERE user_id=?").run(remaining.n ? c.restaurant_id : null, remaining.n, remaining.n, userId);
    }
    return viewCart(userId);
  });
}
function validatedCart(userId: string, maxTotal?: number) {
  const profile = effectiveProfile(userId), cart = cartRow(userId), lines = items(userId);
  if (!lines.length || !cart.restaurant_id) throw new AppError('EMPTY_CART', 'Cart is empty');
  const r = restaurant(cart.restaurant_id);
  if (!r.is_open) throw new AppError('RESTAURANT_CLOSED', 'Restaurant is closed');
  for (const line of lines) assertEligible(profile, line);
  const totalPaise = lines.reduce((sum, d) => sum + d.price_paise * d.quantity, 2500);
  const capPaise = Math.min(profile.budget_paise, maxTotal == null ? profile.budget_paise : Math.round(maxTotal * 100));
  if (totalPaise > capPaise) throw new AppError('BUDGET_EXCEEDED', `Total ₹${rupees(totalPaise)} exceeds budget ₹${rupees(capPaise)}`);
  const eta = Math.max(...lines.map(d => d.prep_minutes)) + travelMinutes(profile, r);
  return { profile, cart, lines, r, totalPaise, capPaise, eta };
}
export function previewOrder(userId: string, input: { max_total?: number; challenge_id?: string; acknowledge_high_value?: boolean } = {}) {
  return transaction(() => {
    const snapshot = validatedCart(userId, input.max_total);
    let kind: 'confirmation' | 'high_value_challenge' = 'confirmation';
    if (snapshot.totalPaise > 200000) {
      if (!input.challenge_id || !input.acknowledge_high_value) kind = 'high_value_challenge';
      else {
        const challenge = db.prepare('SELECT * FROM previews WHERE id_hash=? AND user_id=? AND kind=?').get(hashToken(input.challenge_id), userId, 'high_value_challenge') as Record<string, unknown> | undefined;
        if (!challenge || Number(challenge.expires_at) < Date.now() || challenge.used_at !== null || Number(challenge.cart_version) !== snapshot.cart.version || Number(challenge.total_paise) !== snapshot.totalPaise) throw new AppError('INVALID_HIGH_VALUE_ACK', 'High value acknowledgement is invalid or stale');
        db.prepare('UPDATE previews SET used_at=? WHERE id_hash=?').run(Date.now(), hashToken(input.challenge_id));
      }
    }
    const id = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + 10 * 60_000;
    db.prepare('INSERT INTO previews(id_hash,user_id,cart_version,restaurant_id,total_paise,max_total_paise,expires_at,kind) VALUES (?,?,?,?,?,?,?,?)')
      .run(hashToken(id), userId, snapshot.cart.version, snapshot.r.id, snapshot.totalPaise, snapshot.capPaise, expiresAt, kind);
    return { ...viewCart(userId), expires_at: new Date(expiresAt).toISOString(),
      confirmation_id: kind === 'confirmation' ? id : null,
      high_value_challenge_id: kind === 'high_value_challenge' ? id : null,
      requires_high_value_acknowledgement: kind === 'high_value_challenge' };
  });
}
export function placeOrder(userId: string, confirmationId: string) {
  return transaction(() => {
    const hash = hashToken(confirmationId);
    const existing = db.prepare('SELECT id FROM orders WHERE confirmation_hash=? AND user_id=?').get(hash, userId) as { id: string } | undefined;
    if (existing) return trackOrder(userId, existing.id);
    const preview = db.prepare('SELECT * FROM previews WHERE id_hash=? AND user_id=? AND kind=?').get(hash, userId, 'confirmation') as Record<string, unknown> | undefined;
    if (!preview || preview.used_at !== null || Number(preview.expires_at) < Date.now()) throw new AppError('INVALID_CONFIRMATION', 'Confirmation is missing, expired, or already used');
    const snapshot = validatedCart(userId, Number(preview.max_total_paise) / 100);
    if (snapshot.cart.version !== Number(preview.cart_version) || snapshot.r.id !== preview.restaurant_id || snapshot.totalPaise !== Number(preview.total_paise)) throw new AppError('STALE_PREVIEW', 'Cart or price changed; preview again');
    const now = Date.now(), id = randomUUID();
    db.prepare('INSERT INTO orders(id,user_id,restaurant_id,total_paise,address,eta_minutes,status,created_at,updated_at,confirmation_hash) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, userId, snapshot.r.id, snapshot.totalPaise, snapshot.profile.address, snapshot.eta, 'PLACED', now, now, hash);
    const insertItem = db.prepare('INSERT INTO order_items(order_id,dish_id,name,price_paise,quantity) VALUES (?,?,?,?,?)');
    for (const line of snapshot.lines) insertItem.run(id, line.id, line.name, line.price_paise, line.quantity);
    db.prepare('INSERT INTO order_events(order_id,status,created_at) VALUES (?,?,?)').run(id, 'PLACED', now);
    db.prepare('UPDATE previews SET used_at=? WHERE id_hash=?').run(now, hash);
    db.prepare('DELETE FROM cart_items WHERE user_id=?').run(userId);
    db.prepare("UPDATE carts SET restaurant_id=NULL,version=version+1,excluded_allergens='[]',requested_diet=NULL WHERE user_id=?").run(userId);
    return trackOrder(userId, id);
  });
}
export function trackOrder(userId: string, orderId: string) {
  const row = db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(orderId, userId) as Record<string, unknown> | undefined;
  if (!row) throw new AppError('ORDER_NOT_FOUND', 'Order not found', 404);
  const orderItems = db.prepare('SELECT dish_id,name,price_paise,quantity FROM order_items WHERE order_id=?').all(orderId) as { dish_id: string; name: string; price_paise: number; quantity: number }[];
  const events = db.prepare('SELECT status,created_at FROM order_events WHERE order_id=? ORDER BY id').all(orderId) as { status: string; created_at: number }[];
  return { id: orderId, status: row.status, total: rupees(Number(row.total_paise)), address: row.address,
    eta_minutes: row.eta_minutes, created_at: new Date(Number(row.created_at)).toISOString(),
    items: orderItems.map(x => ({ dish_id: x.dish_id, name: x.name, price: rupees(x.price_paise), quantity: x.quantity })),
    events: events.map(x => ({ status: x.status, at: new Date(x.created_at).toISOString() })) };
}
export function cancelOrder(userId: string, orderId: string) {
  return transaction(() => {
    const order = trackOrder(userId, orderId);
    if (!['PLACED', 'ACCEPTED'].includes(String(order.status))) throw new AppError('CANNOT_CANCEL', `Order is ${order.status} and cannot be cancelled`);
    const now = Date.now();
    db.prepare('UPDATE orders SET status=?,updated_at=? WHERE id=? AND user_id=?').run('CANCELLED', now, orderId, userId);
    db.prepare('INSERT INTO order_events(order_id,status,created_at) VALUES (?,?,?)').run(orderId, 'CANCELLED', now);
    return trackOrder(userId, orderId);
  });
}
export function advanceOrders(now = Date.now()): void {
  const rows = db.prepare("SELECT id,status,created_at FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')").all() as { id: string; status: string; created_at: number }[];
  for (const row of rows) {
    const age = now - row.created_at;
    const target = age >= 60_000 ? 'DELIVERED' : age >= 45_000 ? 'OUT_FOR_DELIVERY' : age >= 30_000 ? 'PREPARING' : age >= 15_000 ? 'ACCEPTED' : 'PLACED';
    const sequence = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
    if (sequence.indexOf(target) > sequence.indexOf(row.status)) transaction(() => {
      const current = db.prepare('SELECT status FROM orders WHERE id=?').get(row.id) as { status: string };
      if (current.status === 'CANCELLED') return;
      for (let i = sequence.indexOf(current.status) + 1; i <= sequence.indexOf(target); i++) {
        const transitionAt = row.created_at + i * 15_000;
        db.prepare('UPDATE orders SET status=?,updated_at=? WHERE id=?').run(sequence[i], transitionAt, row.id);
        db.prepare('INSERT INTO order_events(order_id,status,created_at) VALUES (?,?,?)').run(row.id, sequence[i], transitionAt);
      }
    });
  }
}
