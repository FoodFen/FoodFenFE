import QuidoneWheelPicker from '@quidone/react-native-wheel-picker';
import { View } from 'react-native';

import { Text } from '@/components/ui/Text';
import { useAppTheme } from '@/hooks/useAppTheme';
import { colorsFor } from '@/theme/colors';

export interface WheelPickerItem<T extends string | number> {
  value: T;
  label: string;
}

export interface WheelPickerProps<T extends string | number> {
  data: WheelPickerItem<T>[];
  value: T;
  onChange: (value: T) => void;
  itemHeight?: number;
  visibleItemCount?: number;
  width?: number | 'auto' | `${number}%`;
  /** A bold unit readout (e.g. "kg") shown to the right of the wheel; the wheel itself stays centred. */
  sideLabel?: string;
}

/** A scroll-wheel numeric input, themed to match the app palette. */
export function WheelPicker<T extends string | number>({
  data,
  value,
  onChange,
  itemHeight = 56,
  visibleItemCount = 5,
  width,
  sideLabel,
}: WheelPickerProps<T>) {
  const { resolved } = useAppTheme();
  const colors = colorsFor(resolved);

  const picker = (
    <QuidoneWheelPicker
      data={data}
      value={value}
      onValueChanging={({ item }) => onChange(item.value)}
      onValueChanged={({ item }) => onChange(item.value)}
      itemHeight={itemHeight}
      visibleItemCount={visibleItemCount}
      width={width}
      enableScrollByTapOnItem
      itemTextStyle={{
        color: colors.fg,
        fontSize: 26,
        fontFamily: 'Inter_700Bold',
        includeFontPadding: false,
        textAlignVertical: 'center',
      }}
      overlayItemStyle={{ borderTopWidth: 2, borderBottomWidth: 2, borderColor: colors.brand }}
    />
  );

  if (!sideLabel) return picker;

  const label = sideLabel.trim();

  return (
    <View className="w-full flex-row items-center justify-center gap-3">
      {/* Invisible twin of the label on the left keeps the wheel itself centred. */}
      <View className="opacity-0" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text variant="heading" tone="brand" className="text-xl">
          {label}
        </Text>
      </View>
      {picker}
      <Text variant="heading" tone="brand" className="text-xl">
        {label}
      </Text>
    </View>
  );
}
