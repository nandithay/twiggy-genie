import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const path = resolve(process.env.DATABASE_PATH || './data/twiggy.sqlite');
mkdirSync(dirname(path), { recursive: true });
export const db = new DatabaseSync(path);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id), diet TEXT NOT NULL,
  allergens TEXT NOT NULL, city TEXT NOT NULL, address TEXT NOT NULL DEFAULT '',
  lat REAL, lng REAL, budget_paise INTEGER NOT NULL DEFAULT 50000
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL, cuisine TEXT NOT NULL, rating REAL NOT NULL DEFAULT 0,
  lat REAL NOT NULL, lng REAL NOT NULL, is_open INTEGER NOT NULL DEFAULT 1,
  open_hours TEXT NOT NULL DEFAULT '', price_band INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price_paise INTEGER NOT NULL,
  is_veg INTEGER NOT NULL, is_jain INTEGER NOT NULL DEFAULT 0,
  egg_only INTEGER NOT NULL DEFAULT 0, spice INTEGER NOT NULL DEFAULT 0,
  allergens TEXT, prep_minutes INTEGER NOT NULL DEFAULT 20, available INTEGER NOT NULL DEFAULT 1,
  rating REAL NOT NULL DEFAULT 0, veg_type TEXT NOT NULL DEFAULT 'veg'
);
CREATE TABLE IF NOT EXISTS carts (
  user_id TEXT PRIMARY KEY REFERENCES users(id), restaurant_id TEXT REFERENCES restaurants(id),
  version INTEGER NOT NULL DEFAULT 0, excluded_allergens TEXT NOT NULL DEFAULT '[]', requested_diet TEXT
);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES users(id), dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL CHECK(quantity > 0), PRIMARY KEY(user_id,dish_id)
);
CREATE TABLE IF NOT EXISTS previews (
  id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  cart_version INTEGER NOT NULL, restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  total_paise INTEGER NOT NULL, max_total_paise INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, used_at INTEGER,
  kind TEXT NOT NULL CHECK(kind IN ('confirmation','high_value_challenge'))
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  total_paise INTEGER NOT NULL, address TEXT NOT NULL, eta_minutes INTEGER NOT NULL,
  status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  confirmation_hash TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders(id), dish_id TEXT NOT NULL,
  name TEXT NOT NULL, price_paise INTEGER NOT NULL, quantity INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id),
  status TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_by_restaurant ON dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS orders_by_user ON orders(user_id);
`);
for (const [table, column, definition] of [
  ['restaurants', 'open_hours', "TEXT NOT NULL DEFAULT ''"],
  ['restaurants', 'price_band', 'INTEGER NOT NULL DEFAULT 1'],
  ['dishes', 'rating', 'REAL NOT NULL DEFAULT 0'],
  ['dishes', 'veg_type', "TEXT NOT NULL DEFAULT 'veg'"]
  ,['carts', 'excluded_allergens', "TEXT NOT NULL DEFAULT '[]'"]
  ,['carts', 'requested_diet', 'TEXT']
] as const) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

export function transaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function jsonArray(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try { const parsed: unknown = JSON.parse(value); return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []; }
  catch { return []; }
}
