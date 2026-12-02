import Ionicons from '@expo/vector-icons/Ionicons';
import { onlineManager } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { Alert, Image, Keyboard, Pressable, TextInput, View } from 'react-native';
import { ScrollView } from 'react-native-gesture-handler';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, userErrorMessage } from '@/api/errors';
import type { RemoteAiFoodAnalysisResponse } from '@/api/schemas';
import { AiAnalyzingView } from '@/components/logging/AiAnalyzingView';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { NumberField } from '@/components/ui/NumberField';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Text } from '@/components/ui/Text';
import { VerifiedTick } from '@/components/ui/VerifiedTick';
import { foodDisplayName, unitOfFood } from '@/data/foodCatalog';
import { useAuthStore } from '@/features/auth/store';
import { isAiQuotaSpent } from '@/features/diary/aiQuota';
import { per100gOf, useDraftStore } from '@/features/diary/draftStore';
import { foodEmojiFor } from '@/features/diary/foodEmoji';
import {
  useAiQuota,
  useAnalyzeFood,
  useCatalogSearch,
  useLogManualEntry,
} from '@/features/diary/queries';
import { useSavedToastStore } from '@/features/diary/savedToastStore';
import { manualEntrySchema } from '@/features/diary/schemas';
import { suggestedMealType } from '@/features/diary/selectors';
import { dismissLogFlow, usePostLogInterstitial } from '@/features/gamification/queries';
import { useIsPremium } from '@/features/profile/store';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useDebounce } from '@/hooks/useDebounce';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/cn';
import { todayKey } from '@/lib/date';
import { env } from '@/lib/env';
import { haptics } from '@/lib/haptics';
import { macrosReconcile, nutritionForServing } from '@/lib/nutrition';
import { colorsFor } from '@/theme/colors';
import type { CatalogFood, InputMethod } from '@/types/models';

/**
 * Manual detailed food entry (UC-12).
 *
 * The user types the final aggregate numbers — name, amount label, calories and
 * the three macros — logged as one `input_method: 'manual'` `food_entry` with
 * no ingredient breakdown. Typing the name shows a floating catalog list;
 * picking one prefills every field from its default serving, all editable. The
 * kcal-vs-macros check is a soft note.
 *
 * The Image tab and the Describe tab both send their input to the backend AI
 * (`useAnalyzeFood`) and get back itemized ingredient rows, which are pushed
 * into `useDraftStore` and handed off to the meal composer
 * (`app/log/meal.tsx`) for the user to review and save — the AI never writes
 * a `food_entry` directly. Describe covers a one-sentence description
 * ("a bowl of beef pho") typed or spoken — the mic button fills the same
 * text field via on-device speech-to-text (`expo-speech-recognition`)
 * rather than opening a separate flow.
 */

type AmountUnit = 'g' | 'serving';
type CaptureMode = 'manual' | 'image' | 'describe';
type PickedImage = Pick<ImagePicker.ImagePickerAsset, 'uri' | 'fileName' | 'mimeType'>;
const MAX_SUGGESTIONS = 8;
const IMAGE_TIP_KEYS = ['imageTip1', 'imageTip2', 'imageTip3'] as const;
const DESCRIBE_EXAMPLE_KEYS = [
  'describeExample1',
  'describeExample2',
  'describeExample3',
  'describeExample4',
] as const;

/**
 * Seed a fresh meal draft from an AI analysis and hand off to the composer.
 *
 * Rows may be matched to the catalog by the server: `catalogFoodId` (null when
 * unmatched) is saved onto `ingredient.catalog_food_id`, and `verified` rides
 * along on the draft row like `confidence`. `confidence` rides along on the draft row so the composer
 * can flag an uncertain guess, but `DraftIngredient` is the only place it
 * lives — `IngredientInput` (what `useLogMeal` actually persists) has no such
 * field, so it never reaches the database.
 */
function applyAnalysisToDraft(
  result: RemoteAiFoodAnalysisResponse,
  inputMethod: InputMethod,
): void {
  const draft = useDraftStore.getState();
  draft.start(todayKey(), suggestedMealType());

  for (const ing of result.ingredients) {
    draft.addIngredient({
      name: ing.name,
      quantityG: ing.quantityG,
      kcal: ing.kcal,
      carbsG: ing.carbsG,
      proteinG: ing.proteinG,
      fatG: ing.fatG,
      fiberG: ing.fiberG ?? null,
      catalogFoodId: ing.catalogFoodId ?? null,
      confidence: ing.confidence,
      verified: ing.verified ?? false,
      per100g: per100gOf(ing, ing.quantityG),
    });
  }

  useDraftStore.setState({
    name: result.mealName,
    inputMethod,
    imageUrl: result.imageUrl ?? null,
  });

  router.replace('/log/meal');
}

export default function ManualEntryScreen() {
  const { t, locale } = useTranslation();
  const { resolved } = useAppTheme();
  const colors = colorsFor(resolved);
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ mode?: string; imageUri?: string }>();

  const logManual = useLogManualEntry();
  const finishLogging = usePostLogInterstitial('food', dismissLogFlow);
  const analyzeFood = useAnalyzeFood();
  const isPremium = useIsPremium();

  // No session needed: signed-out users get a few free AI tries, counted
  // server-side by device id. Running out routes to Premium (see `onAiError`).
  const aiAvailable = env.hasBackend && onlineManager.isOnline();

  const signedIn = useAuthStore((state) => state.session !== null);
  const quota = useAiQuota(aiAvailable, signedIn).data;

  const showLimitReached = () => router.push('/premium');

  const onAiError = (error: unknown) => {
    haptics.error();
    if (error instanceof ApiError && error.kind === 'trial_exhausted') {
      showLimitReached();
      return;
    }
    Alert.alert(
      t('logManual', 'aiErrorTitle'),
      userErrorMessage(error, t('logManual', 'aiErrorFallback')),
    );
  };

  const [captureMode, setCaptureMode] = useState<CaptureMode>(
    params.mode === 'image' || params.mode === 'describe' ? params.mode : 'manual',
  );
  const [pickedImage, setPickedImage] = useState<PickedImage | null>(
    params.imageUri ? { uri: params.imageUri } : null,
  );
  const [seenImageUri, setSeenImageUri] = useState(params.imageUri);
  if (params.imageUri !== seenImageUri) {
    setSeenImageUri(params.imageUri);
    if (params.imageUri) {
      setPickedImage({ uri: params.imageUri });
      setCaptureMode('image');
    }
  }

  const [smartText, setSmartText] = useState('');
  // Which method actually produced `smartText` — set on every edit, typed or
  // spoken, so `applyAnalysisToDraft` records the entry under the right one
  // instead of always attributing it to typing.
  const [smartTextSource, setSmartTextSource] = useState<InputMethod>('type');

  // Known-empty quota never reaches the network; the server stays the authority
  // when the cached quota is missing or stale (see `onAiError`).
  const imageLimited = isAiQuotaSpent(quota, 'image');
  const describeLimited = isAiQuotaSpent(
    quota,
    smartTextSource === 'voice' ? 'voice' : 'text',
  );

  const pickImage = async (source: 'camera' | 'library') => {
    if (imageLimited) {
      showLimitReached();
      return;
    }
    if (source === 'camera') {
      router.push('/log/camera');
      return;
    }

    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return;

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.7,
    });

    if (result.canceled || !result.assets[0]) return;
    haptics.selection();
    setPickedImage(result.assets[0]);
  };

  const analyzeImage = () => {
    if (!pickedImage || analyzeFood.isPending) return;
    if (imageLimited) {
      showLimitReached();
      return;
    }

    analyzeFood.mutate(
      {
        type: 'image',
        uri: pickedImage.uri,
        fileName: pickedImage.fileName ?? 'photo.jpg',
        mimeType: pickedImage.mimeType ?? 'image/jpeg',
      },
      {
        onSuccess: (result) => {
          haptics.success();
          applyAnalysisToDraft(result, 'image');
        },
        onError: onAiError,
      },
    );
  };

  const analyzeSmartText = () => {
    const description = smartText.trim();
    if (analyzeFood.isPending) return;
    if (describeLimited) {
      showLimitReached();
      return;
    }
    if (!description) return;

    analyzeFood.mutate(
      {
        type: 'text',
        description,
        inputMethod: smartTextSource === 'voice' ? 'voice' : 'text',
      },
      {
        onSuccess: (result) => {
          haptics.success();
          applyAnalysisToDraft(result, smartTextSource);
        },
        onError: onAiError,
      },
    );
  };

  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState<string | null>(null);
  const [nameFocused, setNameFocused] = useState(false);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (blurTimer.current) clearTimeout(blurTimer.current);
    },
    [],
  );

  const [amount, setAmount] = useState<number | null>(null);
  const [amountUnit, setAmountUnit] = useState<AmountUnit>('g');
  const [isDrink, setIsDrink] = useState(false);
  const [kcal, setKcal] = useState<number | null>(null);
  const [carbsG, setCarbsG] = useState<number | null>(null);
  const [proteinG, setProteinG] = useState<number | null>(null);
  const [fatG, setFatG] = useState<number | null>(null);
  const [fiberG, setFiberG] = useState<number | null>(null);

  const debouncedName = useDebounce(name, 250);
  const search = useCatalogSearch(debouncedName);
  const suggestions = (search.data ?? []).slice(0, MAX_SUGGESTIONS);
  const showSuggestions =
    nameFocused && debouncedName.trim().length >= 2 && suggestions.length > 0;

  const macrosPresent = carbsG !== null && proteinG !== null && fatG !== null;

  const parsed = useMemo(
    () =>
      manualEntrySchema.safeParse({
        name,
        amount,
        amountUnit,
        kcal,
        carbsG,
        proteinG,
        fatG,
        fiberG: isPremium ? fiberG : null,
      }),
    [name, amount, amountUnit, kcal, carbsG, proteinG, fatG, fiberG, isPremium],
  );

  const canSave =
    name.trim().length > 0 && kcal !== null && macrosPresent && parsed.success;

  const showWarning =
    kcal !== null && macrosPresent && !macrosReconcile(kcal, { carbsG, proteinG, fatG });

  const pickSuggestion = (food: CatalogFood) => {
    haptics.selection();
    if (blurTimer.current) clearTimeout(blurTimer.current);

    const servingId =
      food.servings.find((s) => s.default)?.id ?? food.servings[0]?.id ?? '';
    const serving = food.servings.find((s) => s.id === servingId);
    const n = nutritionForServing(food, 1, servingId);

    setName(foodDisplayName(food, locale));
    setAmount(serving ? Math.round(serving.grams) : null);
    setAmountUnit('g');
    setIsDrink(unitOfFood(food) === 'ml');
    setKcal(n.kcal);
    setCarbsG(n.carbsG);
    setProteinG(n.proteinG);
    setFatG(n.fatG);
    setFiberG(n.fiberG ?? null);
    setNameFocused(false);
    Keyboard.dismiss();
  };

  const save = () => {
    if (!parsed.success || logManual.isPending) return;
    const v = parsed.data;

    logManual.mutate(
      {
        name: v.name,
        emoji: emoji && emoji.length > 0 ? emoji : null,
        mealType: suggestedMealType(),
        loggedOn: todayKey(),
        amount: v.amount,
        amountUnit: v.amountUnit,
        totalKcal: v.kcal,
        carbsG: v.carbsG,
        proteinG: v.proteinG,
        fatG: v.fatG,
        fiberG: v.fiberG,
      },
      {
        onSuccess: () => {
          haptics.success();
          useSavedToastStore.getState().show(t('logSaved', 'added').replace('{name}', v.name));
          finishLogging();
        },
        onError: (error) => {
          haptics.error();
          Alert.alert(
            t('logManual', 'saveErrorTitle'),
            userErrorMessage(error, t('logManual', 'saveErrorFallback')),
          );
        },
      },
    );
  };

  return (
    <View className="flex-1 bg-bg">
      <ScreenHeader
        title={t(
          'logManual',
          captureMode === 'describe'
            ? 'modeDescribe'
            : captureMode === 'image'
              ? 'modeImage'
              : 'modeManual',
        )}
        icon="close"
        onPress={() => router.dismiss()}
        accessibilityLabel={t('common', 'cancel')}
      />

      <Animated.View key={captureMode} entering={FadeIn.duration(180)} className="flex-1">
        {captureMode === 'image' ? (
          aiAvailable ? (
            <ImageCapturePanel
              image={pickedImage}
              isAnalyzing={analyzeFood.isPending}
              onPick={pickImage}
              onAnalyze={analyzeImage}
              onClear={() => setPickedImage(null)}
            />
          ) : (
            <View className="flex-1 justify-center">
              <EmptyState
                icon="alert-circle-outline"
                title={t('logManual', 'aiUnavailableTitle')}
                description={t('logManual', 'aiUnavailableDescription')}
                actionLabel={t('logCamera', 'scanBarcode')}
                onAction={() => router.push('/log/camera')}
              />
              <Text variant="caption" tone="subtle" className="px-8 text-center">
                {t('logCamera', 'offlineBarcodeOnly')}
              </Text>
            </View>
          )
        ) : captureMode === 'describe' ? (
          aiAvailable ? (
            <DescribePanel
              text={smartText}
              onChangeText={(value) => {
                setSmartText(value);
                setSmartTextSource('type');
              }}
              onSpeechResult={(value) => {
                setSmartText(value);
                setSmartTextSource('voice');
              }}
              onAnalyze={analyzeSmartText}
              isAnalyzing={analyzeFood.isPending}
            />
          ) : (
            <View className="flex-1 justify-center">
              <EmptyState
                icon="alert-circle-outline"
                title={t('logManual', 'aiUnavailableTitle')}
                description={t('logManual', 'aiUnavailableDescription')}
              />
            </View>
          )
        ) : (
          <>
            <View className="relative z-20 flex-row items-center gap-2 px-4 pt-1">
              <TextInput
                value={emoji ?? foodEmojiFor({ name, mealType: suggestedMealType() })}
                onChangeText={(next) => setEmoji(next)}
                selectTextOnFocus
                accessibilityLabel={t('logManual', 'chooseEmojiA11y')}
                textAlignVertical="center"
                style={{ includeFontPadding: false }}
                className="h-12 w-12 p-0 rounded-card border border-border bg-surface text-center text-[21px]"
              />

              <TextInput
                className="flex-1 font-bold font-sans text-[26.25px] text-fg"
                value={name}
                onChangeText={(next) => {
                  setName(next);
                  setIsDrink(false);
                }}
                onFocus={() => {
                  if (blurTimer.current) clearTimeout(blurTimer.current);
                  setNameFocused(true);
                }}
                onBlur={() => {
                  blurTimer.current = setTimeout(() => setNameFocused(false), 120);
                }}
                placeholder={t('logManual', 'mealName')}
                placeholderTextColor={colors.fgSubtle}
                autoCapitalize="sentences"
                autoFocus
                accessibilityLabel={t('logManual', 'mealName')}
              />

              {showSuggestions ? (
                <View
                  style={{ elevation: 8 }}
                  accessibilityLabel={t('logManual', 'suggestionsA11y')}
                  className="absolute inset-x-4 top-14 overflow-hidden rounded-card border border-border bg-surface"
                >
                  <ScrollView
                    style={{ maxHeight: 176 }}
                    nestedScrollEnabled
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator
                  >
                    {suggestions.map((food, index) => (
                      <Pressable
                        key={food.id}
                        onPress={() => pickSuggestion(food)}
                        accessibilityRole="button"
                        accessibilityLabel={t('logManual', 'pickSuggestionA11y').replace(
                          '{name}',
                          foodDisplayName(food, locale),
                        )}
                        className={cn(
                          'px-3 py-3 active:bg-surface-alt',
                          index > 0 && 'border-t border-border',
                        )}
                      >
                        <View className="flex-row items-center gap-1.5">
                          <Text variant="body" numberOfLines={1} className="shrink">
                            {foodDisplayName(food, locale)}
                          </Text>
                          <VerifiedTick verified={food.verified} />
                        </View>
                      </Pressable>
                    ))}
                  </ScrollView>
                </View>
              ) : null}
            </View>

            <KeyboardAwareScrollView
              className="flex-1"
              contentContainerStyle={{ padding: 16, gap: 18, paddingBottom: 24 }}
              keyboardShouldPersistTaps="handled"
              bottomOffset={24}
            >
              <Field label={t('logManual', 'amountEaten')}>
                <View className="flex-row items-center gap-2">
                  <UnitPill
                    label={t('logManual', isDrink ? 'milliliters' : 'grams')}
                    selected={amountUnit === 'g'}
                    onPress={() => setAmountUnit('g')}
                  />
                  <UnitPill
                    label={t('logManual', 'serving')}
                    selected={amountUnit === 'serving'}
                    onPress={() => setAmountUnit('serving')}
                  />
                  <NumberField
                    compact
                    value={amount}
                    onChange={setAmount}
                    min={0}
                    max={amountUnit === 'g' ? 5000 : 50}
                    precision={amountUnit === 'g' ? 0 : 1}
                    placeholder="0"
                  />
                </View>
              </Field>

              <View className="gap-1">
                <Field label={t('logManual', 'calories')}>
                  <NumberField
                    compact
                    value={kcal}
                    onChange={setKcal}
                    min={0}
                    max={20000}
                    precision={0}
                    placeholder="0"
                  />
                </Field>
                {showWarning ? (
                  <Text variant="caption" tone="warning">
                    {t('logManual', 'reconcileWarning')}
                  </Text>
                ) : null}
              </View>

              <View className="gap-1">
                <Text variant="caption" tone="subtle">
                  {t('logManual', 'macros')}
                </Text>
                <MacroRow
                  dotClassName="bg-carbs"
                  label={t('logManual', 'carbs')}
                  value={carbsG}
                  onChange={setCarbsG}
                />
                <MacroRow
                  dotClassName="bg-protein"
                  label={t('logManual', 'protein')}
                  value={proteinG}
                  onChange={setProteinG}
                />
                <MacroRow
                  dotClassName="bg-fat"
                  label={t('logManual', 'fat')}
                  value={fatG}
                  onChange={setFatG}
                />
              </View>

              {isPremium ? (
                <Field label={t('common', 'fiberG')}>
                  <NumberField
                    compact
                    value={fiberG}
                    onChange={setFiberG}
                    min={0}
                    max={200}
                    precision={1}
                    placeholder="0"
                  />
                </Field>
              ) : null}

              <Button
                label={t('logManual', 'save')}
                onPress={save}
                disabled={!canSave}
                loading={logManual.isPending}
                fullWidth
                size="lg"
              />
            </KeyboardAwareScrollView>
          </>
        )}
      </Animated.View>

      <View
        style={{ paddingBottom: insets.bottom + 10 }}
        className="border-t border-border px-4 pt-3"
      >
        <ModeSegments
          value={captureMode}
          onChange={setCaptureMode}
          options={[
            { value: 'describe', label: t('logManual', 'modeDescribe') },
            { value: 'image', label: t('logManual', 'modeImage') },
            { value: 'manual', label: t('logManual', 'modeManual') },
          ]}
        />
      </View>
    </View>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View className="flex-row items-center justify-between gap-3">
      <Text variant="label" tone="muted">
        {label}
      </Text>
      {children}
    </View>
  );
}

function MacroRow({
  label,
  dotClassName,
  value,
  onChange,
}: {
  label: string;
  dotClassName: string;
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  return (
    <View className="flex-row items-center justify-between py-1.5">
      <View className="flex-row items-center gap-2">
        <View className={cn('h-2.5 w-2.5 rounded-pill', dotClassName)} />
        <Text variant="body">{label}</Text>
      </View>
      <NumberField
        compact
        value={value}
        onChange={onChange}
        min={0}
        max={2000}
        precision={1}
        placeholder="0"
      />
    </View>
  );
}

function UnitPill({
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
        'h-9 justify-center rounded-pill border px-3',
        selected ? 'border-brand bg-brand' : 'border-border bg-surface',
      )}
    >
      <Text variant="caption" tone={selected ? 'onBrand' : 'muted'}>
        {label}
      </Text>
    </Pressable>
  );
}

const PILL_SPRING = { damping: 20, stiffness: 260, mass: 0.7 };

function ModeSegments({
  value,
  options,
  onChange,
}: {
  value: CaptureMode;
  options: { value: CaptureMode; label: string }[];
  onChange: (next: CaptureMode) => void;
}) {
  const reducedMotion = useReducedMotion();
  const [layouts, setLayouts] = useState<
    Partial<Record<CaptureMode, { x: number; width: number }>>
  >({});
  const pillX = useSharedValue(0);
  const pillWidth = useSharedValue(0);
  const placed = useRef(false);

  const active = layouts[value];
  const activeX = active?.x;
  const activeWidth = active?.width;
  useEffect(() => {
    if (activeX === undefined || activeWidth === undefined) return;
    if (reducedMotion || !placed.current) {
      pillX.set(activeX);
      pillWidth.set(activeWidth);
      placed.current = true;
      return;
    }
    pillX.set(withSpring(activeX, PILL_SPRING));
    pillWidth.set(withSpring(activeWidth, PILL_SPRING));
  }, [activeX, activeWidth, reducedMotion, pillX, pillWidth]);

  const pillStyle = useAnimatedStyle(() => ({
    width: pillWidth.value,
    transform: [{ translateX: pillX.value }],
  }));

  return (
    <View
      className="flex-row rounded-pill bg-surface-alt p-1"
      accessibilityRole="tablist"
    >
      <Animated.View
        pointerEvents="none"
        style={[
          {
            position: 'absolute',
            top: 4,
            bottom: 4,
            left: 0,
            shadowColor: '#000',
            shadowOpacity: 0.12,
            shadowRadius: 4,
            shadowOffset: { width: 0, height: 1 },
            elevation: 2,
          },
          pillStyle,
        ]}
        className="rounded-pill bg-surface"
      />
      {options.map((option) => (
        <Pressable
          key={option.value}
          onLayout={(event: LayoutChangeEvent) => {
            const { x, width } = event.nativeEvent.layout;
            setLayouts((prev) =>
              prev[option.value]?.x === x && prev[option.value]?.width === width
                ? prev
                : { ...prev, [option.value]: { x, width } },
            );
          }}
          onPress={() => {
            if (option.value === value) return;
            haptics.selection();
            onChange(option.value);
          }}
          accessibilityRole="tab"
          accessibilityState={{ selected: option.value === value }}
          className="flex-1 items-center justify-center rounded-pill py-2.5"
        >
          <Text variant="label" tone={option.value === value ? 'default' : 'muted'}>
            {option.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Renders `**marked**` spans in the brand color. */
function Highlighted({ text }: { text: string }) {
  return (
    <Text variant="caption" tone="muted">
      {text.split('**').map((part, i) =>
        i % 2 === 1 ? (
          <Text key={i} variant="caption" tone="brand" className="font-bold">
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}

/** The Image mode's whole-screen content: pick a photo, preview it, analyze. */
function ImageCapturePanel({
  image,
  isAnalyzing,
  onPick,
  onAnalyze,
  onClear,
}: {
  image: PickedImage | null;
  isAnalyzing: boolean;
  onPick: (source: 'camera' | 'library') => void;
  onAnalyze: () => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const { resolved } = useAppTheme();
  const colors = colorsFor(resolved);

  return (
    <View className="flex-1 justify-center gap-6 p-6">
      {image && isAnalyzing ? (
        <AiAnalyzingView variant="image" imageUri={image.uri} />
      ) : image ? (
        <View className="gap-4">
          <Image
            source={{ uri: image.uri }}
            className="aspect-square w-full rounded-card"
            resizeMode="cover"
          />
          <Button
            label={t('logManual', 'aiAnalyzePhoto')}
            onPress={onAnalyze}
            loading={isAnalyzing}
            fullWidth
            size="lg"
          />
          <Button
            label={t('logManual', 'aiRetakePhoto')}
            onPress={onClear}
            variant="secondary"
            disabled={isAnalyzing}
            fullWidth
          />
        </View>
      ) : (
        <View className="gap-4">
          <View className="items-center gap-2 pb-2">
            <Ionicons name="camera-outline" size={40} color={colors.fgSubtle} />
            <Text variant="body" tone="muted" className="text-center">
              {t('logManual', 'aiImageHint')}
            </Text>
          </View>
          <View className="gap-1.5 rounded-card border border-border bg-surface px-3 py-2.5">
            {IMAGE_TIP_KEYS.map((key) => (
              <Highlighted key={key} text={t('logManual', key)} />
            ))}
          </View>
          <Button
            label={t('logManual', 'aiTakePhoto')}
            onPress={() => onPick('camera')}
            leading={<Ionicons name="camera" size={18} color={colors.onBrand} />}
            fullWidth
            size="lg"
          />
          <Button
            label={t('logManual', 'aiChooseFromLibrary')}
            onPress={() => onPick('library')}
            variant="secondary"
            leading={<Ionicons name="images-outline" size={18} color={colors.fg} />}
            fullWidth
          />
        </View>
      )}
    </View>
  );
}

/**
 * The Describe mode's whole-screen content: a one-sentence description in,
 * itemized ingredients out — typed, or spoken via the trailing mic button,
 * which fills the same text field through on-device speech-to-text rather
 * than opening a separate flow.
 */
function DescribePanel({
  text,
  onChangeText,
  onSpeechResult,
  onAnalyze,
  isAnalyzing,
}: {
  text: string;
  onChangeText: (value: string) => void;
  onSpeechResult: (value: string) => void;
  onAnalyze: () => void;
  isAnalyzing: boolean;
}) {
  const { t, locale } = useTranslation();
  const { resolved } = useAppTheme();
  const colors = colorsFor(resolved);
  const [isListening, setIsListening] = useState(false);

  // Tracks the latest `isListening` for the unmount cleanup below without
  // making that effect re-run (and re-register) on every state change.
  const isListeningRef = useRef(false);
  useEffect(() => {
    isListeningRef.current = isListening;
  }, [isListening]);
  useEffect(
    () => () => {
      // Switching to the Manual/Image tab mid-sentence must not leave the
      // mic open in the background.
      if (isListeningRef.current) ExpoSpeechRecognitionModule.abort();
    },
    [],
  );

  useSpeechRecognitionEvent('result', (event) => {
    const transcript = event.results[0]?.transcript;
    if (transcript) onSpeechResult(transcript);
  });

  useSpeechRecognitionEvent('end', () => setIsListening(false));

  useSpeechRecognitionEvent('error', (event) => {
    setIsListening(false);

    if (event.error === 'not-allowed') {
      Alert.alert(
        t('logManual', 'describeMicPermissionTitle'),
        t('logManual', 'describeMicPermissionMessage'),
      );
    }
    // Any other error (no-speech, network, ...) just stops listening
    // silently — the mic button is right there to try again.
  });

  const toggleListening = async () => {
    if (isListening) {
      ExpoSpeechRecognitionModule.stop();
      return;
    }

    const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();

    if (!permission.granted) {
      Alert.alert(
        t('logManual', 'describeMicPermissionTitle'),
        t('logManual', 'describeMicPermissionMessage'),
      );
      return;
    }

    haptics.selection();
    setIsListening(true);
    ExpoSpeechRecognitionModule.start({
      lang: locale === 'vi' ? 'vi-VN' : 'en-US',
      interimResults: true,
    });
  };

  return (
    <>
      {isAnalyzing ? (
        <View className="flex-1 justify-center p-6">
          <AiAnalyzingView variant="text" />
        </View>
      ) : (
        <KeyboardAwareScrollView
          className="flex-1"
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: 'center',
            gap: 24,
            padding: 24,
          }}
          keyboardShouldPersistTaps="handled"
          bottomOffset={24}
        >
          <View className="items-center gap-2 pb-2">
            <Ionicons name="sparkles-outline" size={40} color={colors.fgSubtle} />
            <Text variant="body" tone="muted" className="text-center">
              {t('logManual', 'describeHint')}
            </Text>
          </View>
          <Input
            value={text}
            onChangeText={onChangeText}
            placeholder={t('logManual', 'smartEntryPlaceholder')}
            autoCapitalize="sentences"
            returnKeyType="done"
            autoFocus
            trailing={
              <Pressable
                onPress={() => void toggleListening()}
                accessibilityRole="button"
                accessibilityLabel={t(
                  'logManual',
                  isListening ? 'describeStopListening' : 'describeStartListening',
                )}
                hitSlop={8}
              >
                <Ionicons
                  name={isListening ? 'stop-circle' : 'mic-outline'}
                  size={22}
                  color={isListening ? colors.danger : colors.brand}
                />
              </Pressable>
            }
          />
          {isListening ? (
            <Text variant="caption" tone="brand" className="text-center">
              {t('logManual', 'describeListening')}
            </Text>
          ) : null}
          <View className="gap-2">
            <Text variant="caption" tone="subtle">
              {t('logManual', 'describeExamplesTitle')}
            </Text>
            {DESCRIBE_EXAMPLE_KEYS.map((key) => {
              const example = t('logManual', key);
              return (
                <Pressable
                  key={key}
                  onPress={() => {
                    haptics.selection();
                    onChangeText(example.replaceAll('**', ''));
                  }}
                  accessibilityRole="button"
                  className="rounded-card border border-border bg-surface px-3 py-2.5 active:bg-surface-alt"
                >
                  <Highlighted text={example} />
                </Pressable>
              );
            })}
          </View>
          <Button
            label={t('logManual', 'smartEntryAnalyze')}
            onPress={onAnalyze}
            loading={isAnalyzing}
            disabled={text.trim().length === 0}
            fullWidth
            size="lg"
          />
        </KeyboardAwareScrollView>
      )}
    </>
  );
}
