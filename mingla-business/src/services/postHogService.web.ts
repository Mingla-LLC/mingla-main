// META-ORCH-1187 [Growth Analytics Hub] Phase 1 — LEG 3 web stub.
//
// WEB ADAPTER for the native postHogService. Metro's platform resolution
// picks this `.web.ts` over `postHogService.ts` on the buyer-web export, so the
// native `posthog-react-native` SDK NEVER enters the web bundle (it is a native
// module that blows the ORCH-1083 __common initial-bundle budget guard).
//
// Web analytics remains owned entirely by Leg 2's webAnalytics.web.ts. This
// adapter makes the NATIVE PostHog facade inert on web while preserving the
// SAME public interface, except that it forwards the established successful
// signup event (and, from #4856, every `intel_*` event) to that consent-gated web owner
// (same named/default exports, same method signatures) so TypeScript and the
// native callers are unaffected. Imports NOTHING from posthog-react-native.
//
// Preserves I-PROPOSED-1187-ANALYTICS-WEB-ONLY-VIA-WEB-TS.

import { captureWeb, captureWebSearchOutcome } from "../analytics/webAnalytics";

/**
 * Flat, JSON-serializable analytics property bag — kept structurally identical
 * to the native facade so call sites typecheck the same on web.
 */
type AnalyticsProps = Record<string, string | number | boolean | null | undefined>;

// Mirror the native export (web replay sampling is irrelevant; value preserved
// so any consumer reading the constant resolves the same shape).
export const PH_REPLAY_SAMPLE_RATE = 0.2;

function cleanIntelProps(
  props?: AnalyticsProps,
): Record<string, string | number | boolean | null> | undefined {
  if (props === undefined) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

class PostHogService {
  private static instance: PostHogService | null = null;

  static getInstance(): PostHogService {
    if (PostHogService.instance === null) {
      PostHogService.instance = new PostHogService();
    }
    return PostHogService.instance;
  }

  isReady(): boolean {
    return false;
  }

  getClient(): null {
    return null;
  }

  async initialize(): Promise<void> {
    // no-op on web
  }

  identify(_userId: string, _properties?: AnalyticsProps): void {
    // no-op on web
  }

  /** #4226 — web page views are owned by webAnalytics.web.ts; no native screens here. */
  screen(_name: string | null): void {
    // no-op on web
  }

  capture(event: string, properties?: AnalyticsProps): void {
    // #4856 L-3: turnout intelligence analytics reach the consent-gated web
    // PostHog owner so web and phone runs can be compared. Allowlisted by the
    // `intel_` prefix only; undefined values are dropped as on native.
    if (event.startsWith("intel_")) {
      captureWeb(event, cleanIntelProps(properties));
      return;
    }
    if (event === "signup_completed") {
      captureWebSearchOutcome("sign_up", {
        audience: "host",
        page_family: "host_pillar",
        action_state: "succeeded",
      });
    }
  }

  reset(): void {
    // no-op on web
  }

  optOut(): void {
    // no-op on web
  }

  optIn(): void {
    // no-op on web
  }

  getFeatureFlag(_key: string): boolean | string | undefined {
    return undefined;
  }
}

export const postHogService = PostHogService.getInstance();
export { PostHogService };
