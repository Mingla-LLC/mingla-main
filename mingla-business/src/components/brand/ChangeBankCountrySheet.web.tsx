/**
 * #4736 — web build of the bank country change sheet. Web keeps its own
 * country switch; only phones open this sheet (every caller is behind
 * `Platform.OS !== "web"`). Metro picks this file on web so the sheet stays
 * out of the shared boot chunk; iOS, Android, tsc and jest use
 * `ChangeBankCountrySheet.tsx`.
 */
import type React from "react";

import type { ChangeBankCountrySheetProps } from "./ChangeBankCountrySheet";

export type { ChangeBankCountrySheetProps };

export const ChangeBankCountrySheet: React.FC<ChangeBankCountrySheetProps> = () => null;

export default ChangeBankCountrySheet;
