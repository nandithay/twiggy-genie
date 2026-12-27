const aliases: Record<string, string> = {
  peanuts: 'peanut', groundnut: 'peanut', groundnuts: 'peanut',
  milk: 'dairy', lactose: 'dairy', eggs: 'egg', soybean: 'soy', soybeans: 'soy',
  'tree nut': 'tree_nut', 'tree nuts': 'tree_nut', tree_nuts: 'tree_nut',
  'shell fish': 'shellfish'
};
export function normalizeAllergen(value: string): string {
  const key = value.trim().toLowerCase().replace(/[- ]+/g, ' ');
  const base = key.replace(/(?:[_ ]allergen|[_ ]allergy)$/, '');
  return aliases[base] || base.replace(/ /g, '_');
}
export function normalizeAllergens(values: string[]): string[] {
  return [...new Set(values.flatMap(value => {
    const normalized = normalizeAllergen(value);
    return normalized === 'nuts' ? ['peanut', 'tree_nut'] : normalized ? [normalized] : [];
  }))];
}
