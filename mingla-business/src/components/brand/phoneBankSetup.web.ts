/**
 * #4736 — web build of `phoneBankSetup.ts`. Web never reaches these (every
 * use is behind `Platform.OS !== "web"`; web keeps its hosted pages), so each
 * is an inert stand-in with the answer web already gets: nothing rendered, the
 * switch off, no change status. This keeps the phone flows and their copy out
 * of the shared web boot chunk.
 */
import type { PhoneBankSetup } from "./phoneBankSetup";

const nothing = (): null => null;
const unavailable = (): "native_unavailable" => "native_unavailable";

const phoneBankSetup = {
  BankCountryLockedNote: nothing,
  ConnectOnboardingNative: nothing,
  ConnectSetupFailedState: nothing,
  NativePayoutsFlow: nothing,
  bankCountryChangeView: (): "hidden" => "hidden",
  decideConnectOnboardingSurface: (): "browser" => "browser",
  isNativeConnectModuleAvailable: (): boolean => false,
  loadChangeBankCountrySheet: () => nothing,
  secureSetupFailureReason: unavailable,
  secureSetupT: (): string => "",
  unavailableSurfaceReason: unavailable,
  useBankCountryChangeStatus: () => ({ data: undefined }),
  useNativeConnectOnboardingRelease: (): { flagLive: boolean; devForce: boolean } => ({
    flagLive: false,
    devForce: false,
  }),
} as unknown as PhoneBankSetup;

export default phoneBankSetup;
