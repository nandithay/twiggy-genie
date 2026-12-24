import { seedProvidedDatasetIfNeeded } from '../server/seed.ts';
const result = seedProvidedDatasetIfNeeded();
if (!result) throw new Error('Place restaurants.json and dishes.json in twiggy_genie_v1/');
console.log(`Seeded ${result.restaurants} restaurants and ${result.dishes} dishes`);
