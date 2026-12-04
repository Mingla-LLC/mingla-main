/**
 * #4736 — web build of `phoneBankSetup.ts`. Web never reaches these (every
 * use is behind `Platform.OS !== "web"`; web keeps its hosted pages), so one
 * inert stand-in answers every name: nothing rendered, the switch off, no
 * change status. The phone flows and their copy stay out of the web boot chunk.
 */
import type { PhoneBankSetup } from "./phoneBankSetup";

const none = (): null => null;
const NA = "native_unavailable";
const answers: Record<string, unknown> = {
  bankCountryChangeView: "hidden",
  decideConnectOnboardingSurface: "browser",
  isNativeConnectModuleAvailable: false,
  loadChangeBankCountrySheet: none,
  secureSetupFailureReason: NA,
  secureSetupT: "",
  unavailableSurfaceReason: NA,
  useBankCountryChangeStatus: { data: undefined },
  useNativeConnectOnboardingRelease: { flagLive: false, devForce: false },
};

const phoneBankSetup = new Proxy({}, {
  get: (_t, name: string) => (name in answers ? (): unknown => answers[name] : none),
}) as unknown as PhoneBankSetup;

export default phoneBankSetup;
