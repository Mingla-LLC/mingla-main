/**
 * #4736 — the phone-only bank setup pieces that more than one screen uses
 * (Payments, bank setup, brand creation, partner earnings), in one module.
 *
 * Every use is behind `Platform.OS !== "web"`: on a phone, bank setup and
 * payouts stay inside the app; web keeps its hosted pages. Web has its own
 * file (`phoneBankSetup.web.ts`) of inert stand-ins, so the shared web boot
 * chunk carries one small object instead of the phone flows and their copy
 * (business-web boot payload budget, ORCH-1083 / #3493). iOS, Android, tsc
 * and jest use this file. One default object (not named exports) keeps the
 * web stand-in small.
 *
 * The change sheet is reached through a loader, required on use: its Sheet
 * primitive must not load with the screens that import this module.
 */
import type React from "react";

import { BankCountryLockedNote } from "./BankCountryLockedNote";
import type { ChangeBankCountrySheetProps } from "./ChangeBankCountrySheet";
import { ConnectOnboardingNative, isNativeConnectModuleAvailable } from "../stripe/ConnectOnboardingNative";
import { ConnectSetupFailedState } from "../stripe/ConnectSetupFailedState";
import { NativePayoutsFlow } from "../stripe/NativePayoutsFlow";
import {
  decideConnectOnboardingSurface,
  secureSetupFailureReason,
  unavailableSurfaceReason,
} from "../stripe/nativeConnectOnboarding";
import { secureSetupT } from "../stripe/secureSetupCopy";
import { bankCountryChangeView, useBankCountryChangeStatus } from "../../hooks/useBankCountryChangeStatus";
import { useNativeConnectOnboardingRelease } from "../../hooks/useNativeConnectOnboardingRelease";

const loadChangeBankCountrySheet = (): React.FC<ChangeBankCountrySheetProps> =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require("./ChangeBankCountrySheet") as typeof import("./ChangeBankCountrySheet")).ChangeBankCountrySheet;

const phoneBankSetup = {
  BankCountryLockedNote,
  ConnectOnboardingNative,
  ConnectSetupFailedState,
  NativePayoutsFlow,
  bankCountryChangeView,
  decideConnectOnboardingSurface,
  isNativeConnectModuleAvailable,
  loadChangeBankCountrySheet,
  secureSetupFailureReason,
  secureSetupT,
  unavailableSurfaceReason,
  useBankCountryChangeStatus,
  useNativeConnectOnboardingRelease,
};

export type PhoneBankSetup = typeof phoneBankSetup;

export default phoneBankSetup;
