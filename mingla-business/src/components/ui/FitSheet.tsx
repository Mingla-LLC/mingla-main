/**
 * #4764 — FitSheet, the sheet sized to its content (see FitSheetBody). Phones
 * load it directly; the web resolves FitSheet.web.tsx, which loads it on demand.
 */
export { FitSheet, type FitSheetProps } from "./FitSheetBody";
