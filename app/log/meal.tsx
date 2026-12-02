import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

import { userErrorMessage } from '@/api/errors';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { NumberField } from '@/components/ui/NumberField';
import { Text } from '@/components/ui/Text';
import { VerifiedTick } from '@/components/ui/VerifiedTick';
import { quantityUnitFor } from '@/data/foodCatalog';
import {
  draftName,
  draftTotals,
  per100gOf,
  useDraftStore,
  type DraftIngredient,
} from '@/features/diary/draftStore';
import { useLogMeal } from '@/features/diary/queries';
import { useSavedToastStore } from '@/features/diary/savedToastStore';
import { usePostLogInterstitial } from '@/features/gamification/queries';
import { useIsPremium } from '@/features/profile/store';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/cn';
import { todayKey } from '@/lib/date';
import { haptics } from '@/lib/haptics';
import { scaleNutrition } from '@/lib/nutrition';
import { colorsFor } from '@/theme/colors';
import { MEAL_TYPES } from '@/types/models';
import type { MealType } from '@/types/models';

/**
 * Compose a meal from its ingredients, then log it.
 *
 * A meal is a list of ingredients with a name, matching how the entry is
 * stored: `food_entry` holds the totals and `ingredient` holds the parts. The
 * totals here are computed from the draft as it is edited, so the number the
 * user sees before saving is the number that gets written.
 */

/** Below this, an AI-guessed row gets a flag inviting a second look. */
const LOW_CONFIDENCE = 0.5;
export default function MealComposerScreen() {
  const params = useLocalSearchParams<{ date?: string; mealType?: MealType }>();
  const { resolved } = useAppTheme();
  const colors = colorsFor(resolved);
  const isPremium = useIsPremium();
  const { t } = useTranslation();

  const draft = useDraftStore();
  const logMeal = useLogMeal();
  const finishLogging = usePostLogInterstitial('food', () => router.dismissAll());

  const date = params.date ?? todayKey();
  const [editingKey, setEditingKey] = useState<string | null>(null);

  const changeGrams = (row: DraftIngredient, grams: number | null) => {
    if (grams === null || grams <= 0 || grams === Math.round(row.quantityG)) return;
    if (row.quantityG <= 0) {
      draft.updateIngredient(row.key, { quantityG: grams });
      return;
    }

    // Scales from the row's per-100 g base when it has one, else by grams / old grams (kcal to whole, macros to 0.1 g, as scaleNutrition does).
    const n = row.per100g
      ? scaleNutrition(row.per100g, grams)
      : scaleNutrition(row, (grams * 100) / row.quantityG);
    draft.updateIngredient(row.key, {
      quantityG: grams,
      kcal: n.kcal,
      carbsG: n.carbsG,
      proteinG: n.proteinG,
      fatG: n.fatG,
      fiberG: n.fiberG ?? null,
    });
  };

  const changeNumber = (
    row: DraftIngredient,
    field: 'kcal' | 'proteinG' | 'carbsG' | 'fatG' | 'fiberG',
    value: number | null,
  ) => {
    if (value === null && field !== 'fiberG') return;

    // per100g is re-derived from the user's numbers so a later grams change scales from them.
    draft.updateIngredient(row.key, {
      [field]: value,
      verified: false,
      per100g: per100gOf({ ...row, [field]: value }, row.quantityG),
    });
  };

  // Start a fresh draft when the flow is entered, keyed on the day and meal
  // that was tapped. Guarded so re-rendering (or returning from the ingredient
  // picker) does not wipe what has been added.
  useEffect(() => {
    if (draft.loggedOn !== date || draft.ingredients.length > 0) return;

    draft.start(date, params.mealType ?? draft.mealType);
    // Intentionally runs on mount only; the store owns the draft from here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totals = useMemo(() => draftTotals(draft.ingredients), [draft.ingredients]);
  const hasMissingFiber = draft.ingredients.some((row) => row.fiberG == null);
  const canSave = draft.ingredients.length > 0 && !logMeal.isPending;

  const save = () => {
    const name = draftName(draft.name, draft.ingredients);

    logMeal.mutate(
      {
        name,
        mealType: draft.mealType,
        inputMethod: draft.inputMethod,
        imageUrl: draft.imageUrl,
        loggedOn: date,
        ingredients: draft.ingredients,
      },
      {
        onSuccess: () => {
          haptics.success();
          useSavedToastStore.getState().show(t('logSaved', 'added').replace('{name}', name));
          draft.reset();
          finishLogging();
        },
        onError: (error) => {
          haptics.error();
          Alert.alert(
            t('logMeal', 'saveErrorTitle'),
            userErrorMessage(error, t('logMeal', 'saveErrorFallback')),
          );
        },
      },
    );
  };

  return (
    <KeyboardAwareScrollView
      className="flex-1 bg-bg"
      contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
      keyboardShouldPersistTaps="handled"
      bottomOffset={24}
    >
      <Card className="gap-4">
        <Input
          label={t('logMeal', 'mealNameLabel')}
          value={draft.name}
          onChangeText={draft.setName}
          placeholder={draftName('', draft.ingredients)}
          hint={t('logMeal', 'mealNameHint')}
          autoCapitalize="sentences"
        />

        <View className="gap-2">
          <Text variant="label" tone="muted">
            {t('logMeal', 'mealLabel')}
          </Text>

          <View className="flex-row flex-wrap gap-2">
            {MEAL_TYPES.map((meal) => (
              <Chip
                key={meal}
                label={t('mealType', meal)}
                selected={meal === draft.mealType}
                onPress={() => draft.setMealType(meal)}
              />
            ))}
          </View>
        </View>
      </Card>

      <Card flush className="overflow-hidden">
        <View className="flex-row items-center justify-between px-4 pb-2 pt-4">
          <Text variant="heading">{t('entryDetail', 'ingredients')}</Text>
          {draft.ingredients.length > 0 ? (
            <Text variant="mono" tone="muted">
              {totals.kcal} kcal
            </Text>
          ) : null}
        </View>

        {draft.ingredients.length === 0 ? (
          <View className="px-4 pb-3">
            <Text variant="body" tone="subtle">
              {t('logMeal', 'emptyHint')}
            </Text>
          </View>
        ) : (
          <View className="border-t border-border">
            {draft.ingredients.map((row) => (
              <View key={row.key} className="border-b border-border">
                <Pressable
                  onPress={() => {
                    haptics.selection();
                    setEditingKey(editingKey === row.key ? null : row.key);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={t('logMeal', 'editIngredientA11y').replace(
                    '{name}',
                    row.name,
                  )}
                  accessibilityState={{ expanded: editingKey === row.key }}
                  className="flex-row items-center gap-3 px-4 py-3 active:bg-surface-alt"
                >
                  <View className="flex-1 gap-0.5">
                    <View className="flex-row items-center gap-1.5">
                      <Text variant="body" numberOfLines={1}>
                        {row.name}
                      </Text>
                      <VerifiedTick verified={row.verified} />
                      {row.confidence !== undefined && row.confidence < LOW_CONFIDENCE ? (
                        <Ionicons
                          name="help-circle-outline"
                          size={14}
                          color={colors.warning}
                          accessibilityLabel={t('logMeal', 'lowConfidenceA11y')}
                        />
                      ) : null}
                    </View>
                    <Text variant="caption" tone="muted">
                      {Math.round(row.quantityG)} {quantityUnitFor(row.catalogFoodId)} · {row.proteinG}P / {row.carbsG}C /{' '}
                      {row.fatG}F
                    </Text>
                    {isPremium && (row.fiberG === undefined || row.fiberG === null) ? (
                      <Text variant="caption" tone="subtle">
                        {t('logMeal', 'fiberMissing')}
                      </Text>
                    ) : null}
                  </View>

                  <Text variant="mono" tone="muted">
                    {row.kcal}
                  </Text>

                  <Pressable
                    onPress={() => {
                      haptics.impact();
                      draft.removeIngredient(row.key);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t('logMeal', 'removeIngredientA11y').replace(
                      '{name}',
                      row.name,
                    )}
                    hitSlop={8}
                  >
                    <Ionicons name="close-circle" size={20} color={colors.fgSubtle} />
                  </Pressable>
                </Pressable>
                {editingKey === row.key ? (
                  <View className="gap-3 px-4 pb-3">
                    <Input
                      label={t('logMeal', 'ingredientNameLabel')}
                      value={row.name}
                      onChangeText={(name) => draft.updateIngredient(row.key, { name, verified: false })}
                      autoCapitalize="sentences"
                    />
                    <NumberField
                      label={t(
                        'logMeal',
                        quantityUnitFor(row.catalogFoodId) === 'ml'
                          ? 'ingredientMlLabel'
                          : 'ingredientGramsLabel',
                      )}
                      suffix={quantityUnitFor(row.catalogFoodId)}
                      value={Math.round(row.quantityG)}
                      onChange={(grams) => changeGrams(row, grams)}
                      min={1}
                      max={5000}
                    />
                    <View className="gap-2">
                      <View className="flex-row gap-3">
                        <NumberCell
                          label="kcal"
                          value={row.kcal}
                          onChange={(v) => changeNumber(row, 'kcal', v)}
                          max={5000}
                          precision={0}
                        />
                        <NumberCell
                          label={t('onboardingFinalize', 'protein')}
                          value={row.proteinG}
                          onChange={(v) => changeNumber(row, 'proteinG', v)}
                          max={1000}
                          precision={1}
                        />
                      </View>
                      <View className="flex-row gap-3">
                        <NumberCell
                          label={t('onboardingFinalize', 'carbs')}
                          value={row.carbsG}
                          onChange={(v) => changeNumber(row, 'carbsG', v)}
                          max={1000}
                          precision={1}
                        />
                        <NumberCell
                          label={t('onboardingFinalize', 'fat')}
                          value={row.fatG}
                          onChange={(v) => changeNumber(row, 'fatG', v)}
                          max={1000}
                          precision={1}
                        />
                      </View>
                      {isPremium ? (
                        <View className="flex-row gap-3">
                          <NumberCell
                            label={t('common', 'fiberG')}
                            value={row.fiberG ?? null}
                            onChange={(v) => changeNumber(row, 'fiberG', v)}
                            max={200}
                            precision={1}
                          />
                          <View className="flex-1" />
                        </View>
                      ) : null}
                      {row.verified === true ? (
                        <Text variant="caption" tone="subtle">
                          {t('logMeal', 'editRemovesVerified')}
                        </Text>
                      ) : null}
                    </View>
                    {row.verified === false ? (
                      <Button
                        label={t('logMeal', 'swapVerified')}
                        onPress={() =>
                          router.push({
                            pathname: '/log/ingredient',
                            params: { replace: row.key, q: row.name },
                          })
                        }
                        variant="secondary"
                        size="sm"
                        leading={
                          <Ionicons name="swap-horizontal" size={18} color={colors.fg} />
                        }
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        )}

        <Pressable
          onPress={() => {
            haptics.selection();
            router.push('/log/ingredient');
          }}
          accessibilityRole="button"
          accessibilityLabel={t('logMeal', 'addIngredientA11y')}
          className="flex-row items-center gap-2 border-t border-border px-4 py-3 active:bg-surface-alt"
        >
          <Text variant="label" tone="brand">
            {t('logMeal', 'addIngredientLabel')}
          </Text>
        </Pressable>
      </Card>

      {draft.ingredients.length > 0 ? (
        <Card className="gap-3">
          <View className="flex-row items-baseline justify-between">
            <Text variant="heading">{t('entryDetail', 'total')}</Text>
            <Text variant="title">{totals.kcal.toLocaleString()} kcal</Text>
          </View>

          <View className="gap-2 border-t border-border pt-3">
            <TotalRow
              label={t('onboardingFinalize', 'protein')}
              value={`${totals.proteinG} g`}
            />
            <TotalRow
              label={t('onboardingFinalize', 'carbs')}
              value={`${totals.carbsG} g`}
            />
            <TotalRow label={t('onboardingFinalize', 'fat')} value={`${totals.fatG} g`} />
            {isPremium ? (
              <TotalRow
                label={t('entryDetail', 'fiber')}
                value={
                  totals.fiberG === undefined || totals.fiberG === null
                    ? '—'
                    : `${totals.fiberG} g${hasMissingFiber ? '+' : ''}`
                }
              />
            ) : totals.fiberG !== undefined && totals.fiberG !== null ? (
              <Pressable
                onPress={() => router.push('/premium')}
                accessibilityRole="button"
                className="flex-row items-center justify-between active:opacity-70"
              >
                <Text variant="body" tone="muted">
                  {t('entryDetail', 'fiber')}
                </Text>
                <View className="flex-row items-center gap-1.5">
                  <Ionicons name="lock-closed" size={12} color={colors.brand} />
                  <Text variant="caption" tone="brand">
                    {t('common', 'premium')}
                  </Text>
                </View>
              </Pressable>
            ) : null}
          </View>
        </Card>
      ) : null}

      <Button
        label={t('logMeal', 'saveToDiary')}
        onPress={save}
        disabled={!canSave}
        loading={logMeal.isPending}
        fullWidth
        size="lg"
      />
    </KeyboardAwareScrollView>
  );
}

function NumberCell({
  label,
  value,
  onChange,
  max,
  precision,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  max: number;
  precision: number;
}) {
  return (
    <View className="flex-1 flex-row items-center justify-between gap-2">
      <Text variant="label" tone="muted" numberOfLines={1} className="shrink">
        {label}
      </Text>
      <NumberField
        compact
        label={label}
        value={value}
        onChange={onChange}
        min={0}
        max={max}
        precision={precision}
      />
    </View>
  );
}

function TotalRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="flex-row items-center justify-between">
      <Text variant="body" tone="muted">
        {label}
      </Text>
      <Text variant="mono">{value}</Text>
    </View>
  );
}

function Chip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      className={cn(
        'h-10 justify-center rounded-pill border px-4',
        selected ? 'border-brand bg-brand' : 'border-border bg-surface',
      )}
    >
      <Text variant="label" tone={selected ? 'onBrand' : 'default'}>
        {label}
      </Text>
    </Pressable>
  );
}
