import { z } from 'zod';

import type { CatalogFood, CatalogServing } from '@/types/models';

import { getScannedFood, saveScannedFood } from './foodCatalog';

/**
 * Barcode -> food, via Open Food Facts.
 *
 * A product saved at the current SCAN_VERSION is answered from local storage
 * with no network. One saved by an older version is re-fetched when online,
 * and the saved copy is returned if that fails. A fresh hit is saved there
 * (and resolves through `getCatalogFood` from then on). Misses are never
 * stored; a product missing protein, carbs or fat counts as not found rather
 * than recording 0 g. Network failures propagate when nothing is saved so the
 * caller can tell "not found" from "could not look".
 */

const OFF_URL = 'https://world.openfoodfacts.org/api/v2/product';
const OFF_FIELDS = 'product_name,product_name_vi,brands,nutriments,serving_quantity,quantity,product_quantity,product_quantity_unit';
const KJ_PER_KCAL = 4.184;
const SCAN_VERSION = 2;

// Open Food Facts sends numbers as numbers or numeric strings, and omits them freely.
const num = z.unknown().transform((value) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;

  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}).optional();

const responseSchema = z.object({
  status: z.number().optional(),
  product: z
    .object({
      product_name: z.string().nullish(),
      product_name_vi: z.string().nullish(),
      brands: z.string().nullish(),
      serving_quantity: num,
      quantity: z.string().nullish(),
      product_quantity: num,
      product_quantity_unit: z.string().nullish(),
      nutriments: z
        .object({
          'energy-kcal_100g': num,
          energy_100g: num,
          proteins_100g: num,
          carbohydrates_100g: num,
          fat_100g: num,
          fiber_100g: num,
        })
        .optional(),
    })
    .optional(),
});

const PACKAGE_UNITS: Record<string, { factor: number; liquid: boolean }> = {
  ml: { factor: 1, liquid: true },
  cl: { factor: 10, liquid: true },
  l: { factor: 1000, liquid: true },
  g: { factor: 1, liquid: false },
  kg: { factor: 1000, liquid: false },
};
const PACKAGE_TEXT = /(\d+(?:[.,]\d+)?)\s*(ml|cl|l|g|kg)\b/gi;

function packageOf(
  product: NonNullable<z.infer<typeof responseSchema>['product']>,
): { size: number; liquid: boolean } | undefined {
  const unit = PACKAGE_UNITS[product.product_quantity_unit?.trim().toLowerCase() ?? ''];
  if (unit && product.product_quantity && product.product_quantity > 0) {
    return { size: product.product_quantity * unit.factor, liquid: unit.liquid };
  }

  const last = [...(product.quantity ?? '').matchAll(PACKAGE_TEXT)].pop();
  const textUnit = PACKAGE_UNITS[last?.[2]?.toLowerCase() ?? ''];
  const size = Number(last?.[1]?.replace(',', '.'));
  if (!textUnit || !(size > 0)) return undefined;

  return { size: size * textUnit.factor, liquid: textUnit.liquid };
}

function toCatalogFood(
  code: string,
  body: z.infer<typeof responseSchema>,
): CatalogFood | null {
  const product = body.status === 1 ? body.product : undefined;
  if (!product) return null;

  const name = product.product_name_vi?.trim() || product.product_name?.trim();
  const n = product.nutriments;
  if (!name || !n) return null;

  // Rounded to whole kcal; kJ converted at 4.184 kJ per kcal.
  const kcal =
    n['energy-kcal_100g'] ??
    (n.energy_100g === undefined ? undefined : Math.round(n.energy_100g / KJ_PER_KCAL));
  if (kcal === undefined) return null;
  if (
    n.proteins_100g === undefined ||
    n.carbohydrates_100g === undefined ||
    n.fat_100g === undefined
  ) {
    return null;
  }

  const id = `off:${code}`;
  const servingGrams = product.serving_quantity ?? 0;
  const pack = packageOf(product);
  const unit = pack?.liquid ? 'ml' : 'g';
  const servings: CatalogServing[] = [];

  // A 100 g package serving would be mistaken for the plain "100 g" serving.
  if (servingGrams > 0 && servingGrams !== 100) {
    servings.push({
      id: `${id}-s0`,
      label: `1 phần (~${Math.round(servingGrams)} ${unit})`,
      grams: servingGrams,
      default: true,
    });
  }
  if (pack && pack.size !== servingGrams && pack.size !== 100) {
    servings.push({
      id: `${id}-pkg`,
      label: `1 sản phẩm (~${Math.round(pack.size)} ${unit})`,
      grams: pack.size,
      default: servings.length === 0,
    });
  }
  servings.push({ id: `${id}-s${servings.length}`, label: '100 g', grams: 100 });

  return {
    id,
    name,
    brand: product.brands?.split(',')[0]?.trim() || undefined,
    aliases: [],
    category: 'barcode',
    per100g: {
      kcal,
      proteinG: n.proteins_100g,
      carbsG: n.carbohydrates_100g,
      fatG: n.fat_100g,
      fiberG: n.fiber_100g ?? null,
    },
    servings,
    ...(pack?.liquid ? { liquid: true } : {}),
    scanVersion: SCAN_VERSION,
  };
}

export async function lookupBarcode(code: string): Promise<CatalogFood | null> {
  const saved = getScannedFood(`off:${code}`);
  if (saved?.scanVersion === SCAN_VERSION) return saved;

  try {
    const response = await fetch(
      `${OFF_URL}/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`,
      { headers: { 'User-Agent': 'FoodFen/1.0' } },
    );
    if (response.status === 404) return saved ?? null;
    if (!response.ok) throw new Error(`Open Food Facts responded ${response.status}.`);

    const food = toCatalogFood(code, responseSchema.parse(await response.json()));
    if (!food) return saved ?? null;

    saveScannedFood(food);

    return food;
  } catch (error) {
    if (saved) return saved;

    throw error;
  }
}
