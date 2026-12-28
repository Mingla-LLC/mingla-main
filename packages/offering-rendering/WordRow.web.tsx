/**
 * Issue #5022: WordRow.tsx in a browser, which has no text size of its own to answer:
 * always the plain row its caller wrote. Every visitor downloads this first, so it stays small.
 */
import type { ReactElement } from "react";
import { Text, View } from "react-native";

import type { RowText as PhoneRowText, WordRowProps } from "./WordRow";

export const ROW_STACKS_ABOVE = 1.25;
export const RowText = Text as unknown as typeof PhoneRowText;
export const WordRow = ({ as: Box = View, before, after, stacked: _, children, ...props }: WordRowProps): ReactElement =>
  <Box {...props}>{before}{children}{after}</Box>;
