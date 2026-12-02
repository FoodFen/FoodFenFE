import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

import { userErrorMessage } from '@/api/errors';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { NumberField } from '@/components/ui/NumberField';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Text } from '@/components/ui/Text';
import { VerifiedTick } from '@/components/ui/VerifiedTick';
import { foodDisplayName, getCatalogFood, quantityUnitFor, unitOfFood } from '@/data/foodCatalog';
import {
  useCatalogSearch,
  useQuickLogFood,
  useRecentFoods,
} from '@/features/diary/queries';
import { useSavedToastStore } from '@/features/diary/savedToastStore';
import { dismissLogFlow, usePostLogInterstitial } from '@/features/gamification/queries';
import { useIsPremium } from '@/features/profile/store';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useDebounce } from '@/hooks/useDebounce';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/cn';
import { haptics } from '@/lib/haptics';
import {
  gramsForServing,
  isGramServing,
  nutritionForServing,
  servingLabelFor,
} from '@/lib/nutrition';
import { colorsFor } from '@/theme/colors';
import type { CatalogFood } from '@/types/models';

/**
 * Search the bundled catalog, choose a portion, log it as a one-item entry.
 *
 * The empty state is the user's recent picks — tapping one jumps to the
 * portion step with its last portion prefilled. A `foodId` param (the barcode
 * camera's hit) opens straight on the portion step. Everything after picking a
 * food mirrors the portion step in `app/log/ingredient.tsx`, but it writes
 * straight to the diary rather than a meal draft.
 */
function defaultServingId(food: CatalogFood): string {
  return food.servings.find((s) => s.default)?.id ?? food.servings[0]?.id ?? '';
}

export default function SearchFoodScreen() {
  const { foodId } = useLocalSearchParams<{ foodId?: string }>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<{
    food: CatalogFood;
    servingId: string;
    quantity: number;
  } | null>(() => {
    const food = foodId ? getCatalogFood(foodId) : undefined;

    return food ? { food, servingId: defaultServingId(food), quantity: 1 } : null;
  });

  const debounced = useDebounce(query, 250);
  const recents = useRecentFoods();
  const recentIds = useMemo(
    () => (recents.data ?? []).map((row) => row.catalogFoodId),
    [recents.data],
  );
  const search = useCatalogSearch(debounced, recentIds);

  const { t, locale } = useTranslation();
  const { resolved } = useAppTheme();
  const colors = colorsFor(resolved);

  if (selected) {
    return (
      <PortionStep
        food={selected.food}
        initialServingId={selected.servingId}
        initialQuantity={selected.quantity}
        onBack={() => setSelected(null)}
        fromBarcode={Boolean(foodId)}
      />
    );
  }

  const open = (food: CatalogFood, servingId?: string, quantity = 1) => {
    haptics.selection();
    setSelected({ food, servingId: servingId ?? defaultServingId(food), quantity });
  };

  const results = search.data ?? [];
  const showResults = debounced.trim().length >= 2;
  const recentRows = (recents.data ?? []).filter((row) => {
    const food = getCatalogFood(row.catalogFoodId);

    return food && !food.archived;
  });

  return (
    <View className="flex-1 bg-bg">
      <ScreenHeader
        title={t('logSearch', 'layoutTitle')}
        icon="close"
        onPress={() => router.dismiss()}
        accessibilityLabel={t('common', 'cancel')}
      />

      <View className="px-4 pb-2 pt-3">
        <Input
          value={query}
          onChangeText={setQuery}
          placeholder={t('logSearch', 'searchPlaceholder')}
          autoFocus
          returnKeyType="search"
          leading={<Ionicons name="search" size={18} color={colors.fgSubtle} />}
          trailing={
            query.length > 0 ? (
              <Pressable
                onPress={() => setQuery('')}
                accessibilityRole="button"
                accessibilityLabel={t('logSearch', 'clearSearchA11y')}
                hitSlop={8}
              >
                <Ionicons name="close-circle" size={18} color={colors.fgSubtle} />
              </Pressable>
            ) : null
          }
        />
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" className="flex-1">
        {!showResults && recentRows.length > 0 ? (
          <View className="pt-1">
            <Text variant="label" tone="muted" className="px-4 py-2">
              {t('logSearch', 'recentHeading')}
            </Text>
            {recentRows.map((row) => {
              const food = getCatalogFood(row.catalogFoodId);
              if (!food) return null;

              const serving =
                [...food.servings].sort(
                  (a, b) =>
                    Math.abs(a.grams - row.quantityG) - Math.abs(b.grams - row.quantityG),
                )[0] ?? food.servings[0];
              const quantity = serving ? Math.max(row.quantityG / serving.grams, 0.5) : 1;

              return (
                <FoodRow
                  key={row.catalogFoodId}
                  name={foodDisplayName(food, locale)}
                  verified={food.verified}
                  detail={`${Math.round(row.quantityG)} ${quantityUnitFor(row.catalogFoodId)}`}
                  a11y={t('logSearch', 'recentA11y').replace(
                    '{name}',
                    foodDisplayName(food, locale),
                  )}
                  onPress={() => open(food, serving?.id, Math.round(quantity * 2) / 2)}
                />
              );
            })}
          </View>
        ) : null}

        {showResults
          ? results.map((food) => (
              <FoodRow
                key={food.id}
                name={foodDisplayName(food, locale)}
                verified={food.verified}
                detail={perServingLabel(food, t('logSearch', 'perServing'))}
                a11y={t('logSearch', 'foodA11y')
                  .replace('{name}', foodDisplayName(food, locale))
                  .replace('{kcal}', String(food.per100g.kcal))}
                onPress={() => open(food)}
              />
            ))
          : null}

        {showResults && results.length === 0 && !search.isFetching ? (
          <EmptyState
            icon="search-outline"
            title={t('logSearch', 'noMatches')}
            description={t('logSearch', 'noMatchesDescription').replace(
              '{query}',
              debounced.trim(),
            )}
          />
        ) : null}

        {!showResults && recentRows.length === 0 ? (
          <View className="px-4 pt-3">
            <Text variant="caption" tone="subtle">
              {t('logSearch', 'searchHint')}
            </Text>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

/** "{kcal} kcal / {serving}" for a food's default (or first) serving. */
function perServingLabel(food: CatalogFood, template: string): string {
  const serving = food.servings.find((s) => s.default) ?? food.servings[0];
  const grams = serving?.grams ?? 100;
  const label = serving ? servingLabelFor(serving, unitOfFood(food)) : '100 g';
  const kcal = Math.round((food.per100g.kcal * grams) / 100);

  return template.replace('{kcal}', String(kcal)).replace('{serving}', label);
}

function FoodRow({
  name,
  verified,
  detail,
  a11y,
  onPress,
}: {
  name: string;
  verified?: boolean;
  detail: string;
  a11y: string;
  onPress: () => void;
}) {
  const { resolved } = useAppTheme();
  const colors = colorsFor(resolved);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      className="flex-row items-center gap-3 border-b border-border px-4 py-3 active:bg-surface-alt"
    >
      <View className="flex-1 gap-0.5">
        <View className="flex-row items-center gap-1.5">
          <Text variant="body" numberOfLines={1} className="shrink">
            {name}
          </Text>
          <VerifiedTick verified={verified} />
        </View>
        <Text variant="caption" tone="muted" numberOfLines={1}>
          {detail}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={colors.fgSubtle} />
    </Pressable>
  );
}

function PortionStep({
  food,
  initialServingId,
  initialQuantity,
  onBack,
  fromBarcode,
}: {
  food: CatalogFood;
  initialServingId: string;
  initialQuantity: number;
  onBack: () => void;
  fromBarcode: boolean;
}) {
  const { t, locale } = useTranslation();
  const { resolved } = useAppTheme();
  const colors = colorsFor(resolved);
  const isPremium = useIsPremium();
  const quickLog = useQuickLogFood();
  const finishLogging = usePostLogInterstitial(
    'food',
    fromBarcode ? () => router.dismissAll() : dismissLogFlow,
  );

  const [servingId, setServingId] = useState(initialServingId);
  const [quantity, setQuantity] = useState(() => {
    const initial = food.servings.find((s) => s.id === initialServingId);
    return initial && isGramServing(initial)
      ? Math.round(initialQuantity * initial.grams)
      : initialQuantity;
  });

  const serving = food.servings.find((s) => s.id === servingId) ?? food.servings[0];
  const unit = unitOfFood(food);
  const isGram = serving !== undefined && isGramServing(serving);
  const servingQuantity = isGram ? quantity / serving.grams : quantity;
  const grams = serving ? gramsForServing(servingQuantity, serving) : quantity;
  const nutrition = nutritionForServing(food, servingQuantity, servingId);

  const save = () => {
    if (quickLog.isPending) return;

    quickLog.mutate(
      { catalogFoodId: food.id, servingId, quantity: servingQuantity },
      {
        onSuccess: () => {
          haptics.success();
          useSavedToastStore
            .getState()
            .show(t('logSaved', 'added').replace('{name}', foodDisplayName(food, locale)));
          finishLogging();
        },
        onError: (error) => {
          haptics.error();
          Alert.alert(
            t('logSearch', 'addErrorTitle'),
            userErrorMessage(error, t('logMeal', 'saveErrorFallback')),
          );
        },
      },
    );
  };

  return (
    <View className="flex-1 bg-bg">
      <ScreenHeader
        title={foodDisplayName(food, locale)}
        icon="arrow-back"
        onPress={onBack}
        accessibilityLabel={t('logIngredient', 'backToSearch')}
      />

      <KeyboardAwareScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 16, gap: 16 }}
        keyboardShouldPersistTaps="handled"
        bottomOffset={24}
      >
        <Card className="gap-4">
          <View className="gap-2">
            <Text variant="label" tone="muted">
              {t('logSearch', 'serving')}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {food.servings.map((row) => {
                const isSelected = row.id === servingId;

                return (
                  <Pressable
                    key={row.id}
                    onPress={() => {
                      haptics.selection();
                      setServingId(row.id);
                      setQuantity(isGramServing(row) ? 100 : 1);
                    }}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: isSelected }}
                    className={cn(
                      'h-10 justify-center rounded-pill border px-4',
                      isSelected ? 'border-brand bg-brand' : 'border-border bg-surface',
                    )}
                  >
                    <Text variant="label" tone={isSelected ? 'onBrand' : 'default'}>
                      {servingLabelFor(row, unit)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View className="flex-row items-center justify-between">
            <Text variant="label" tone="muted">
              {t('logSearch', 'amount')}
            </Text>
            <NumberField
              compact
              label={t('logSearch', 'amount')}
              value={quantity}
              onChange={(next) => setQuantity(next ?? (isGram ? 10 : 0.5))}
              min={isGram ? 10 : 0.5}
              max={isGram ? 5000 : 20}
              precision={isGram ? 0 : 1}
            />
          </View>
        </Card>

        <Card className="gap-3">
          <View className="flex-row items-baseline justify-between">
            <Text variant="heading">{t('logIngredient', 'calories')}</Text>
            <Text variant="title">{nutrition.kcal.toLocaleString()}</Text>
          </View>
          <View className="gap-2 border-t border-border pt-3">
            <Row
              label={t('logIngredient', unit === 'ml' ? 'weightMl' : 'weight')}
              value={`${Math.round(grams)} ${unit}`}
            />
            <Row
              label={t('onboardingFinalize', 'protein')}
              value={`${nutrition.proteinG} g`}
            />
            <Row
              label={t('onboardingFinalize', 'carbs')}
              value={`${nutrition.carbsG} g`}
            />
            <Row label={t('onboardingFinalize', 'fat')} value={`${nutrition.fatG} g`} />
            {nutrition.fiberG !== undefined && nutrition.fiberG !== null ? (
              isPremium ? (
                <Row label={t('entryDetail', 'fiber')} value={`${nutrition.fiberG} g`} />
              ) : (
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
              )
            ) : null}
          </View>
        </Card>

        <Button
          label={t('logSearch', 'add')}
          onPress={save}
          loading={quickLog.isPending}
          disabled={quantity <= 0}
          fullWidth
          size="lg"
        />
      </KeyboardAwareScrollView>
    </View>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View className="flex-row items-center justify-between">
      <Text variant="body" tone="muted">
        {label}
      </Text>
      <Text variant="mono">{value}</Text>
    </View>
  );
}
