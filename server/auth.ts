import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { db, transaction } from './db.ts';
import { normalizeAllergens } from './allergens.ts';

export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type Profile = { user_id: string; diet: Diet; allergens: string[]; city: string; address: string; lat: number | null; lng: number | null; budget_paise: number };

export function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }
function passwordHash(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}
function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  const actual = scryptSync(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
function issueToken(userId: string): string {
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (?,?,?)').run(hashToken(token), userId, Date.now() + 30 * 24 * 60 * 60 * 1000);
  return token;
}
export function createUser(input: { email?: string; password?: string; diet: Diet; allergens: string[]; city: string; address?: string; budget: number; lat?: number; lng?: number }): { userId: string; token: string } {
  return transaction(() => {
    const id = randomUUID();
    const email = input.email || `eval-${id}@twiggy.local`;
    db.prepare('INSERT INTO users(id,email,password_hash,created_at) VALUES (?,?,?,?)').run(id, email.toLowerCase(), input.password ? passwordHash(input.password) : null, Date.now());
    db.prepare('INSERT INTO profiles(user_id,diet,allergens,city,address,lat,lng,budget_paise) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, input.diet, JSON.stringify(normalizeAllergens(input.allergens)), input.city, input.address || '', input.lat ?? null, input.lng ?? null, Math.round(input.budget * 100));
    db.prepare('INSERT INTO carts(user_id,version) VALUES (?,0)').run(id);
    return { userId: id, token: issueToken(id) };
  });
}
export function login(email: string, password: string): { userId: string; token: string } | null {
  const user = db.prepare('SELECT id,password_hash FROM users WHERE email=?').get(email.toLowerCase()) as { id: string; password_hash: string | null } | undefined;
  if (!user?.password_hash || !verifyPassword(password, user.password_hash)) return null;
  return { userId: user.id, token: issueToken(user.id) };
}
export function userFromToken(token: string | undefined): string | null {
  if (!token) return null;
  const row = db.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?').get(hashToken(token), Date.now()) as { user_id: string } | undefined;
  return row?.user_id || null;
}
export function getProfile(userId: string): Profile {
  const row = db.prepare('SELECT * FROM profiles WHERE user_id=?').get(userId) as Record<string, unknown> | undefined;
  if (!row) throw new Error('Profile missing');
  return { user_id: userId, diet: row.diet as Diet, allergens: normalizeAllergens(JSON.parse(row.allergens as string)), city: row.city as string, address: row.address as string, lat: row.lat as number | null, lng: row.lng as number | null, budget_paise: row.budget_paise as number };
}
