import React, { forwardRef, useMemo, useState } from "react";
import type { TextInput, TextInputProps } from "react-native";

import { size } from "../../constants/designSystem";
import { HintInput } from "./HintInput";
import { BUSINESS_PHONE_METRICS, type PhoneFieldProps } from "./PhoneField";

/** For a PhoneField whose hint must never be cut: its box grows with the hint. */
export function usePhoneHintBox(): NonNullable<PhoneFieldProps["hintBox"]> {
  const [hintHeight, setHintHeight] = useState(0);
  const [inputComponent] = useState(() =>
    forwardRef<TextInput, TextInputProps>(function PhoneHintInput(props, ref) {
      return <HintInput {...props} ref={ref} usualHeight={size.input - 2} onHintHeight={setHintHeight} />;
    }),
  );
  // The box's own rim sits outside the hint.
  const height = Math.max(size.input, hintHeight + 2);
  return useMemo(
    () => (height === size.input ? { inputComponent } : { inputComponent, metrics: { ...BUSINESS_PHONE_METRICS, height } }),
    [height, inputComponent],
  );
}
