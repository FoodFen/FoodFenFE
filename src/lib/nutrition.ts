import type {
  ActivityLevel,
  CalorieLeftMode,
  CatalogFood,
  CatalogServing,
  DietType,
  Macros,
  Nutrition,
  UserProfile,
} from '@/types/models';

/** Kilocalories per gram. Converts macro targets to grams and back. */
export const KCAL_PER_GRAM = {
  protein: 4,
  carbs: 4,
  fat: 9,
} as const;

/** Kilocalories in one kilogram of body mass — the standard planning figure. */
const KCAL_PER_KG_BODY_MASS = 7700;

/** Daily deficit or surplus is capped at this share of TDEE so the target stays safe. */
const MAX_DELTA_SHARE_OF_TDEE = 0.2;

/** Floors from common clinical guidance; we never target below these. */
const MIN_KCAL_BY_GENDER = { male: 1500, female: 1200, other: 1200 } as const;

/** The pace a new profile starts at — matches `user.weekly_rate_kg`'s column default. */
export const DEFAULT_WEEKLY_RATE_KG = 0.5;

/** Millilitres of water per kilogram of body mass, the usual rule of thumb. */
const WATER_ML_PER_KG = 35;

const ACTIVITY_MULTIPLIERS: Record<ActivityLevel, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
};

const PROTEIN_G_PER_KG_BY_ACTIVITY: Record<ActivityLevel, number> = {
  sedentary: 0.8,
  light: 1.2,
  moderate: 1.6,
  active: 1.8,
  very_active: 2,
};

const PROTEIN_G_PER_KG_BY_GOAL: Record<GoalDirection, number> = {
  lose: 1.6,
  maintain: 1.4,
  gain: 1.4,
};

const PROTEIN_G_PER_KG_BY_DIET: Record<DietType, number> = {
  balanced: 0,
  low_carb: 0,
  high_protein: 2,
  keto: 0,
  vegetarian: 0,
};

const FAT_SHARE_BY_DIET: Record<Exclude<DietType, 'keto'>, number> = {
  balanced: 0.25,
  low_carb: 0.5,
  high_protein: 0.25,
  vegetarian: 0.25,
};

const KETO_CARB_SHARE = 0.05;

export const ACTIVITY_LABELS: Record<ActivityLevel, string> = {
  sedentary: 'Sedentary — little or no exercise',
  light: 'Light — 1–3 days a week',
  moderate: 'Moderate — 3–5 days a week',
  active: 'Active — 6–7 days a week',
  very_active: 'Very active — hard training or physical job',
};

export const DIET_LABELS: Record<DietType, string> = {
  balanced: 'Balanced',
  low_carb: 'Low carb',
  high_protein: 'High protein',
  keto: 'Keto',
  vegetarian: 'Vegetarian',
};

export const EMPTY_NUTRITION: Nutrition = {
  kcal: 0,
  carbsG: 0,
  proteinG: 0,
  fatG: 0,
};

/** Whole years, from the birth year the profile stores. */
export function ageFromBirthYear(birthYear: number, now: Date = new Date()): number {
  return Math.max(now.getFullYear() - birthYear, 0);
}

/**
 * Basal metabolic rate via Mifflin–St Jeor, the equation with the best
 * validated accuracy for the general population.
 *
 * The equation is only defined for male and female. `other` takes the mean of
 * the two constants rather than defaulting to one of them, which would bias
 * the target by ±83 kcal for everyone who selects it.
 */
export function basalMetabolicRate(
  profile: Pick<UserProfile, 'gender' | 'birthYear' | 'height' | 'weightCurrent'>,
  now: Date = new Date(),
): number {
  const age = ageFromBirthYear(profile.birthYear, now);
  const base = 10 * profile.weightCurrent + 6.25 * profile.height - 5 * age;

  switch (profile.gender) {
    case 'male':
      return base + 5;
    case 'female':
      return base - 161;
    case 'other':
      return base - 78;
  }
}

/** Total daily energy expenditure: BMR scaled by activity level. */
export function totalDailyEnergyExpenditure(
  profile: Pick<
    UserProfile,
    'gender' | 'birthYear' | 'height' | 'weightCurrent' | 'activityLevel'
  >,
  now: Date = new Date(),
): number {
  return basalMetabolicRate(profile, now) * ACTIVITY_MULTIPLIERS[profile.activityLevel];
}

export type GoalDirection = 'lose' | 'maintain' | 'gain';

/**
 * Which way the user is trying to move.
 *
 * Derived from goal weight rather than stored, because storing both is storing
 * the same fact twice — and they can disagree.
 */
export function goalDirection(
  profile: Pick<UserProfile, 'weightCurrent' | 'weightGoal'>,
): GoalDirection {
  // A goal within half a kilo of current weight is maintenance, not a plan;
  // a stricter comparison would make everyone who rounds their weight a cutter.
  const difference = profile.weightGoal - profile.weightCurrent;

  if (Math.abs(difference) < 0.5) return 'maintain';

  return difference < 0 ? 'lose' : 'gain';
}

export interface WeightGoalDelta {
  /** Always ≥ 0 — the caller pairs this with `direction` for a sign. */
  deltaKg: number;
  direction: 'above' | 'below' | 'atGoal';
}

/**
 * How far a weight reading sits from the goal, for UC-19's trend display.
 *
 * Same 0.5 kg "close enough" band as `goalDirection`, so the two never
 * disagree about whether someone has reached their goal.
 */
export function weightGoalDelta(currentKg: number, goalKg: number): WeightGoalDelta {
  const diff = currentKg - goalKg;

  if (Math.abs(diff) < 0.5) return { deltaKg: 0, direction: 'atGoal' };

  return { deltaKg: Math.abs(diff), direction: diff > 0 ? 'above' : 'below' };
}

/**
 * Daily calorie change implied by the target rate, capped at 20% of `tdee`.
 * Negative is a deficit, positive a surplus.
 */
export function dailyKcalDelta(
  direction: GoalDirection,
  weeklyRateKg: number,
  tdee: number,
): number {
  if (direction === 'maintain') return 0;

  const magnitude = Math.min(
    (Math.abs(weeklyRateKg) * KCAL_PER_KG_BODY_MASS) / 7,
    MAX_DELTA_SHARE_OF_TDEE * tdee,
  );

  return direction === 'lose' ? -magnitude : magnitude;
}

/** The weekly pace whose daily delta exactly hits the 20%-of-TDEE cap. */
export function maxWeeklyRateKg(
  profile: Pick<
    UserProfile,
    'gender' | 'birthYear' | 'height' | 'weightCurrent' | 'activityLevel'
  >,
  now: Date = new Date(),
): number {
  return (
    (MAX_DELTA_SHARE_OF_TDEE * totalDailyEnergyExpenditure(profile, now) * 7) /
    KCAL_PER_KG_BODY_MASS
  );
}

/**
 * Weeks to close the gap between current and goal weight at the given pace.
 * `0` for `maintain` (there is no gap to close) or a non-positive rate.
 */
export function weeksToGoal(
  profile: Pick<UserProfile, 'weightCurrent' | 'weightGoal'>,
  weeklyRateKg: number,
): number {
  if (weeklyRateKg <= 0 || goalDirection(profile) === 'maintain') return 0;

  return Math.abs(profile.weightGoal - profile.weightCurrent) / weeklyRateKg;
}

/** The daily targets a `daily_goal` row is created from. */
export interface CalculatedTargets {
  targetKcal: number;
  targetCarbsG: number;
  targetProteinG: number;
  targetFatG: number;
  targetWaterMl: number;
}

/**
 * Derive daily targets from the profile.
 *
 * Only used when `calorieCalcMode` is `auto`; a `manual` user's targets come
 * from whatever they typed into their latest `daily_goal` row, and this is
 * never applied over the top of them.
 */
export function calculateTargets(
  profile: Pick<
    UserProfile,
    | 'gender'
    | 'birthYear'
    | 'height'
    | 'weightCurrent'
    | 'weightGoal'
    | 'activityLevel'
    | 'dietType'
    | 'weeklyRateKg'
  > & { proteinGPerKg?: number | null; fatShare?: number | null },
  now: Date = new Date(),
): CalculatedTargets {
  const direction = goalDirection(profile);
  const maintenance = totalDailyEnergyExpenditure(profile, now);
  const targetKcal = Math.round(
    Math.max(
      maintenance + dailyKcalDelta(direction, profile.weeklyRateKg, maintenance),
      MIN_KCAL_BY_GENDER[profile.gender],
    ),
  );

  // Protein is rounded to whole grams first. Keto then fixes carbs at a share
  // of kcal and fat takes the remainder; every other diet fixes fat and carbs
  // take the remainder. Either way the rounded figures are used so the macros
  // reconcile with the kcal target.
  const proteinGPerKg =
    profile.proteinGPerKg ??
    Math.max(
      PROTEIN_G_PER_KG_BY_ACTIVITY[profile.activityLevel],
      PROTEIN_G_PER_KG_BY_GOAL[direction],
      PROTEIN_G_PER_KG_BY_DIET[profile.dietType],
    );
  const targetProteinG = Math.round(profile.weightCurrent * proteinGPerKg);
  const proteinKcal = targetProteinG * KCAL_PER_GRAM.protein;
  let targetCarbsG: number;
  let targetFatG: number;

  if (profile.dietType === 'keto') {
    targetCarbsG = Math.round((targetKcal * KETO_CARB_SHARE) / KCAL_PER_GRAM.carbs);
    targetFatG = Math.max(
      0,
      Math.round((targetKcal - proteinKcal - targetCarbsG * KCAL_PER_GRAM.carbs) / KCAL_PER_GRAM.fat),
    );
  } else {
    targetFatG = Math.round(
      (targetKcal * (profile.fatShare ?? FAT_SHARE_BY_DIET[profile.dietType])) / KCAL_PER_GRAM.fat,
    );
    targetCarbsG = Math.max(
      0,
      Math.round((targetKcal - proteinKcal - targetFatG * KCAL_PER_GRAM.fat) / KCAL_PER_GRAM.carbs),
    );
  }

  return {
    targetKcal,
    targetProteinG,
    targetCarbsG,
    targetFatG,
    targetWaterMl: Math.round((profile.weightCurrent * WATER_ML_PER_KG) / 50) * 50,
  };
}

/**
 * The weekly pace the stored target actually produces — reflects both the
 * 20%-of-TDEE cap and the kcal floor. `0` for maintain.
 */
export function effectiveWeeklyRateKg(
  profile: Parameters<typeof calculateTargets>[0],
  now: Date = new Date(),
): number {
  if (goalDirection(profile) === 'maintain') return 0;

  const { targetKcal } = calculateTargets(profile, now);

  return (
    (Math.abs(targetKcal - totalDailyEnergyExpenditure(profile, now)) * 7) /
    KCAL_PER_KG_BODY_MASS
  );
}

/** What one quantity of a catalog serving weighs. */
export function gramsForServing(quantity: number, serving: CatalogServing): number {
  return quantity * serving.grams;
}

export function isGramServing(serving: CatalogServing): boolean {
  return serving.grams === 100 && /100\s*g/i.test(serving.label);
}

export function servingLabelFor(serving: CatalogServing, unit: 'g' | 'ml'): string {
  return unit === 'ml' && isGramServing(serving) ? '100 ml' : serving.label;
}

export function findServing(
  food: CatalogFood,
  servingId: string,
): CatalogServing | undefined {
  return food.servings.find((serving) => serving.id === servingId);
}

/**
 * Scale a catalog food's per-100 g figures to an actual weight, for prefilling
 * an ingredient row.
 *
 * `fiberG` stays absent when the source has no value: reporting `0` would
 * claim the food contains no fiber rather than that nobody measured it.
 */
export function scaleNutrition(per100g: Nutrition, grams: number): Nutrition {
  const factor = grams / 100;

  return {
    kcal: Math.round(per100g.kcal * factor),
    carbsG: round1(per100g.carbsG * factor),
    proteinG: round1(per100g.proteinG * factor),
    fatG: round1(per100g.fatG * factor),
    fiberG:
      per100g.fiberG === undefined || per100g.fiberG === null
        ? undefined
        : round1(per100g.fiberG * factor),
  };
}

/** Nutrition for a portion expressed in catalog servings. */
export function nutritionForServing(
  food: CatalogFood,
  quantity: number,
  servingId: string,
): Nutrition {
  const serving = findServing(food, servingId) ?? food.servings[0];

  // A food with no servings defined can still be logged by weight in grams.
  return scaleNutrition(
    food.per100g,
    serving ? gramsForServing(quantity, serving) : quantity,
  );
}

/**
 * Sum nutrition across ingredients or entries.
 *
 * `fiberG` survives only if at least one item reported it, so a total of
 * `undefined` still means "not measured" rather than "none".
 */
export function sumNutrition(items: readonly Nutrition[]): Nutrition {
  let kcal = 0;
  let carbsG = 0;
  let proteinG = 0;
  let fatG = 0;
  let fiberG: number | undefined;

  for (const item of items) {
    kcal += item.kcal;
    carbsG += item.carbsG;
    proteinG += item.proteinG;
    fatG += item.fatG;

    if (item.fiberG !== undefined && item.fiberG !== null) {
      fiberG = (fiberG ?? 0) + item.fiberG;
    }
  }

  return {
    kcal: Math.round(kcal),
    carbsG: round1(carbsG),
    proteinG: round1(proteinG),
    fatG: round1(fatG),
    fiberG: fiberG === undefined ? undefined : round1(fiberG),
  };
}

/**
 * Calories still available today.
 *
 * `all_calories` adds exercise back, matching how mainstream trackers present
 * the number. `smart` does not: the activity-level multiplier already bakes
 * routine activity into `targetKcal`, so adding logged exercise back on top
 * would double-count it.
 *
 * `exerciseKcal` here must already be the add-back-eligible portion (see
 * `DiaryDay.addBackEligibleExerciseKcal`), not the full "calories burned"
 * total — ambient movement (steps) is excluded from that portion for the
 * same double-counting reason `smart` mode excludes everything. This
 * function stays agnostic to *why* a figure is or isn't eligible; that
 * decision lives entirely where the figure is computed.
 */
export function kcalRemaining(
  targetKcal: number,
  consumedKcal: number,
  exerciseKcal = 0,
  mode: CalorieLeftMode = 'all_calories',
): number {
  const exerciseAddBack = mode === 'all_calories' ? exerciseKcal : 0;

  return Math.round(targetKcal - consumedKcal + exerciseAddBack);
}

/**
 * Progress toward a target as a 0–1 fraction. Values above the target clamp to
 * 1 so bars do not overflow; use `kcalRemaining` to detect overshoot.
 */
export function progressFraction(consumed: number, target: number): number {
  if (target <= 0) return 0;

  return Math.min(Math.max(consumed / target, 0), 1);
}

/** Adequate-intake guideline (IOM): 14 g of fiber per 1000 kcal eaten. */
const FIBER_G_PER_1000_KCAL = 14;

/**
 * Daily fiber target, derived from the kcal target rather than stored — the
 * server has no fiber goal. Rounded to a whole gram.
 */
export function fiberTargetG(targetKcal: number): number {
  return Math.round((Math.max(targetKcal, 0) / 1000) * FIBER_G_PER_1000_KCAL);
}

/**
 * Energy the macros imply, via the Atwater factors (4 kcal/g carbs and
 * protein, 9 kcal/g fat). Rounded to a whole kcal.
 */
export function kcalFromMacros({ carbsG, proteinG, fatG }: Macros): number {
  return Math.round(
    carbsG * KCAL_PER_GRAM.carbs +
      proteinG * KCAL_PER_GRAM.protein +
      fatG * KCAL_PER_GRAM.fat,
  );
}

/**
 * Whether a stated calorie figure sits within `tolerance` (default 15%) of the
 * energy its macros imply. A soft consistency check for the manual-entry form —
 * never a hard block. True when the macros imply no energy: there is nothing to
 * compare against.
 */
export function macrosReconcile(kcal: number, macros: Macros, tolerance = 0.15): boolean {
  const implied = kcalFromMacros(macros);

  if (implied <= 0) return true;

  return Math.abs(kcal - implied) / implied <= tolerance;
}

/** Share of total calories contributed by each macro, as 0–1 fractions. */
export function macroEnergyShare(macros: Macros): Macros {
  const proteinKcal = macros.proteinG * KCAL_PER_GRAM.protein;
  const carbsKcal = macros.carbsG * KCAL_PER_GRAM.carbs;
  const fatKcal = macros.fatG * KCAL_PER_GRAM.fat;
  const total = proteinKcal + carbsKcal + fatKcal;

  if (total <= 0) return { proteinG: 0, carbsG: 0, fatG: 0 };

  return {
    proteinG: proteinKcal / total,
    carbsG: carbsKcal / total,
    fatG: fatKcal / total,
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export type BmiCategory = 'underweight' | 'healthy' | 'overweight' | 'obese';

/** Body mass index from kg and cm. Standard formula, no age/sex adjustment. */
export function bmi(weightKg: number, heightCm: number): number {
  const heightM = heightCm / 100;

  return weightKg / (heightM * heightM);
}

/** WHO adult BMI bands. */
export function bmiCategory(bmiValue: number): BmiCategory {
  if (bmiValue < 18.5) return 'underweight';
  if (bmiValue < 25) return 'healthy';
  if (bmiValue < 30) return 'overweight';

  return 'obese';
}
