import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { db, transaction } from './db.ts';
import { normalizeAllergens } from './allergens.ts';

const directory = resolve('twiggy_genie_v1');
type SourceRestaurant = { id: string; name: string; city: string; cuisine: string; description: string; lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number };
type SourceDish = { id: string; restaurant_id: string; name: string; veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean; spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number };

export function seedProvidedDatasetIfNeeded(): { restaurants: number; dishes: number } | null {
  if (!existsSync(resolve(directory, 'restaurants.json')) || !existsSync(resolve(directory, 'dishes.json'))) return null;
  const restaurants = JSON.parse(readFileSync(resolve(directory, 'restaurants.json'), 'utf8')) as SourceRestaurant[];
  const dishes = JSON.parse(readFileSync(resolve(directory, 'dishes.json'), 'utf8')) as SourceDish[];
  if (restaurants.length !== 120 || dishes.length !== 3000) throw new Error('Supplied dataset counts changed; inspect before seeding');
  const already = db.prepare("SELECT count(*) AS n FROM restaurants WHERE id LIKE 'R___'").get() as { n: number };
  if (already.n === 120) return { restaurants: 120, dishes: 3000 };
  transaction(() => {
    const demo = db.prepare("SELECT count(*) AS n FROM restaurants WHERE id IN ('spice-garden','coastal-bowl','closed-kitchen')").get() as { n: number };
    if (demo.n) {
      db.exec("DELETE FROM cart_items; DELETE FROM previews; DELETE FROM order_events; DELETE FROM order_items; DELETE FROM orders; DELETE FROM carts; DELETE FROM sessions; DELETE FROM profiles; DELETE FROM users; DELETE FROM dishes; DELETE FROM restaurants;");
    }
    const addRestaurant = db.prepare(`INSERT INTO restaurants(id,name,description,city,cuisine,rating,lat,lng,is_open,open_hours,price_band)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,city=excluded.city,cuisine=excluded.cuisine,rating=excluded.rating,lat=excluded.lat,lng=excluded.lng,is_open=excluded.is_open,open_hours=excluded.open_hours,price_band=excluded.price_band`);
    for (const r of restaurants) addRestaurant.run(r.id, r.name, r.description, r.city, r.cuisine, r.rating, r.lat, r.lng, r.is_open ? 1 : 0, r.open_hours, r.price_band);
    const addDish = db.prepare(`INSERT INTO dishes(id,restaurant_id,name,description,price_paise,is_veg,is_jain,egg_only,spice,allergens,prep_minutes,available,rating,veg_type)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET restaurant_id=excluded.restaurant_id,name=excluded.name,price_paise=excluded.price_paise,is_veg=excluded.is_veg,is_jain=excluded.is_jain,egg_only=excluded.egg_only,spice=excluded.spice,allergens=excluded.allergens,prep_minutes=excluded.prep_minutes,rating=excluded.rating,veg_type=excluded.veg_type`);
    for (const d of dishes) addDish.run(d.id, d.restaurant_id, d.name, '', Math.round(d.price * 100), d.veg_type === 'veg' ? 1 : 0, d.jain_friendly ? 1 : 0, d.veg_type === 'egg' ? 1 : 0, d.spice_level, JSON.stringify(normalizeAllergens(d.allergens)), d.prep_minutes, 1, d.rating, d.veg_type);
  });
  return { restaurants: restaurants.length, dishes: dishes.length };
}
