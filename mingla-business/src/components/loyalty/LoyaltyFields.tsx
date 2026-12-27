/** #5022 — form fields for loyalty: money, a whole number, a choice, words. */
import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { wordWidth } from "@mingla/offering-rendering/wordFit";

import { color, radius, space, type } from "../../constants/designSystem";
import { majorFromMinor } from "../../utils/currency";
import { wholeCurrencyToMinor } from "../../utils/creatorProgramFormat";
import { FieldError } from "../programs/ProgramKit";
import { Input } from "../ui/Input";
import { currencySymbol } from "../ui/fieldModels";
import type { InputVariant } from "../ui/Input.variants";
import { wholeEnding } from "../ui/Words";
import { PROGRAM_GUTTER } from "../programs/programLayout";
import { loyaltyText } from "./LoyaltyPieces";

/** A field is one line in a box of one height (48): its words grow until they fill it, or until its hint wouldn't fit. */
const TALLEST = 2.3;
const FIELD_SIDES = 2 * 14 + 2;

export function useFieldGrowth(hint = "", beside = 0): number {
  const { width } = useWindowDimensions();
  const room = width - 2 * PROGRAM_GUTTER - FIELD_SIDES - beside;
  return Math.max(1, Math.min(TALLEST, room / Math.max(1, wordWidth(hint) * type.body.fontSize)));
}

export function WordsField({
  label,
  value,
  onChange,
  placeholder,
  error,
  help,
  variant = "text",
  testID,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  error?: string | null;
  help?: string;
  variant?: InputVariant;
  testID?: string;
}): React.ReactElement {
  const growth = useFieldGrowth(placeholder);
  return (
    <View style={styles.field}>
      <Text style={loyaltyText.label}>{wholeEnding(label)}</Text>
      <Input
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        variant={variant}
        maxFontSizeMultiplier={growth}
        accessibilityLabel={label}
        testID={testID}
      />
      {help ? <Text style={loyaltyText.soft}>{wholeEnding(help)}</Text> : null}
      <FieldError message={error} />
    </View>
  );
}

const moneyText = (minor: number | null, currency: string): string =>
  minor === null ? "" : String(majorFromMinor(minor, currency));

export function AmountField({
  label,
  minor,
  currency,
  onChange,
  error,
  help,
  testID,
}: {
  label: string;
  minor: number | null;
  currency: string;
  onChange: (next: number | null) => void;
  error?: string | null;
  help?: string;
  testID?: string;
}): React.ReactElement {
  const [text, setText] = useState(() => moneyText(minor, currency));
  const sent = useRef(minor);
  useEffect(() => {
    if (minor === sent.current) return;
    sent.current = minor;
    setText(moneyText(minor, currency));
  }, [minor, currency]);
  return (
    <WordsField
      label={`${label} (${currencySymbol(currency)})`}
      value={text}
      variant="number"
      placeholder="0"
      error={error}
      help={help}
      testID={testID}
      onChange={(next) => {
        setText(next);
        const parsed = wholeCurrencyToMinor(next, currency);
        sent.current = parsed;
        onChange(parsed);
      }}
    />
  );
}

/** A row of choices, one picked. Wraps instead of squeezing. */
export function Choices<T extends string | number>({
  label,
  options,
  value,
  onChange,
  testID,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  testID?: string;
}): React.ReactElement {
  return (
    <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel={label} testID={testID}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: on }}
            aria-checked={on}
            testID={testID ? `${testID}-${option.value}` : undefined}
            style={({ pressed }) => [styles.choice, on ? styles.choiceOn : null, pressed ? styles.pressed : null]}
          >
            <Text style={[styles.choiceText, on ? styles.choiceTextOn : null]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: space[1] },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  choice: {
    minHeight: 44,
    minWidth: 64,
    maxWidth: "100%",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.controlOutline,
    alignItems: "center",
    justifyContent: "center",
  },
  choiceOn: { backgroundColor: color.paper, borderColor: color.paper },
  choiceText: { ...type.chip, color: color.text1, textAlign: "center" },
  choiceTextOn: { color: color.textOnSelected },
  pressed: { opacity: 0.85 },
});
