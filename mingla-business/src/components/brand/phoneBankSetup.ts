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
 * The bank country change is NOT here any more (#4736): web has it too, so
 * it lives in `bankCountryChangeParts` (loaded on demand on web).
 */

import { ConnectOnboardingNative, isNativeConnectModuleAvailable } from "../stripe/ConnectOnboardingNative";
import { ConnectSetupFailedState } from "../stripe/ConnectSetupFailedState";
import { NativePayoutsFlow } from "../stripe/NativePayoutsFlow";
import {
  decideConnectOnboardingSurface,
  secureSetupFailureReason,
  unavailableSurfaceReason,
} from "../stripe/nativeConnectOnboarding";
import { secureSetupT } from "../stripe/secureSetupCopy";
import { useNativeConnectOnboardingRelease } from "../../hooks/useNativeConnectOnboardingRelease";

const phoneBankSetup = {
  ConnectOnboardingNative,
  ConnectSetupFailedState,
  NativePayoutsFlow,
  decideConnectOnboardingSurface,
  isNativeConnectModuleAvailable,
  secureSetupFailureReason,
  secureSetupT,
  unavailableSurfaceReason,
  useNativeConnectOnboardingRelease,
};

export type PhoneBankSetup = typeof phoneBankSetup;

export default phoneBankSetup;
