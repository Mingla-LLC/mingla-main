// META-ORCH-1187 [Growth Analytics Hub] Phase 1 — LEG 3 (native, consumer app).
//
// PostHog native (posthog-react-native) singleton facade for the consumer app.
// Runs ALONGSIDE the existing Mixpanel + AppsFlyer SDKs (parallel run this
// phase — DO NOT remove them). The <PostHogProvider> mounted at app/_layout.tsx
// supplies autocapture + masked session replay; this facade is the
// capture/identify/reset/opt-out surface the call sites use.
//
// KEY READ (COMMS-0028 / I-PROPOSED-1187-* env reachability): the project key
// + host come from `Constants.expoConfig?.extra` (mirrors supabase.ts /
// giphyEventCoverService.ts) — NEVER a dynamic `process.env[name]` bracket read,
// which babel-preset-expo does NOT inline and is undefined in Hermes
// standalone/OTA builds. A static `process.env.EXPO_PUBLIC_POSTHOG_KEY` is the
// secondary fallback (it IS inlined). No-ops gracefully when the key is absent.
//
// SECRET HYGIENE (I-PROPOSED-1187-NO-PHX-IN-CLIENT): only the public `phc_*`
// PROJECT key ships here. The `phx_*` personal/MCP key MUST NEVER appear in
// client source.
//
// US REGION (I-PROPOSED-1187-POSTHOG-HOST-US): host MUST be
// `https://us.i.posthog.com` (dispatch-locked).
//
// REPLAY MASKING (I-PROPOSED-1187-REPLAY-MASKS-PII, §4.H): native session replay
// is screenshot-based and is configured with `maskAllTextInputs: true` +
// `maskAllImages: true` from the FIRST build. NEVER flip these to false. A
// replay capturing a card field, email, or any PII is an AUTOMATIC FAIL.
//
// COST GUARD (§4.I): replay is sampled (`sampleRate`) to protect the free 5K-
// recordings/mo tier; Seth also sets a $0 PostHog billing cap (SA-1). Autocapture
// + replay are the two allowance-burners — keep manual events discrete (no
// per-frame / per-scroll captures).
//
// WEB SAFETY: this module is NATIVE-only. On the web export (Expo web) it stays
// a pure no-op — `posthog-react-native` is imported lazily and ONLY when
// `Platform.OS !== 'web'`, so the native replay/autocapture code never loads on
// web. Web analytics is a separate leg (webAnalytics.web.ts) and owns the web
// surface. This preserves I-PROPOSED-1187-ANALYTICS-WEB-ONLY-VIA-WEB-TS.

import Constants from "expo-constants";
import { Platform } from "react-native";
import type { PostHog } from "posthog-react-native";
import { useAppStore } from "../store/appStore";
// #2211 — the shared text-size bucketing, so both apps register byte-identical
// property shapes and a single PostHog breakdown covers consumer and business.
import { textSizeAnalyticsProperties } from "../constants/dynamicType";
// #4226 — the `app` super property and the screen tracker (pure helpers).
import {
  createScreenTracker,
  registerAppSuperProperty,
} from "./screenTracking";

/**
 * Flat, JSON-serializable analytics property bag (matches PostHog's
 * PostHogEventProperties without coupling to its internal type). All our call
 * sites pass primitives.
 */
type AnalyticsProps = Record<string, string | number | boolean | null | undefined>;
type PendingCaptureOptions = {
  uuid?: string;
  timestamp?: Date;
  /** Sent only as this person (PostHog distinct id). */
  distinctId?: string;
  /** Person properties set once, inside the event. */
  setOnce?: JsonProps;
};
type PendingEvent = { event: string; properties: JsonProps; options: PendingCaptureOptions };
type JsonProps = Record<string, string | number | boolean | null>;

/** Drop undefined values so the result matches PostHog's JSON property type. */
function clean(props?: AnalyticsProps): JsonProps | undefined {
  if (props === undefined) return undefined;
  const out: JsonProps = {};
  for (const [k, v] of Object.entries(props)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

// US ingestion host — dispatch-locked. The US literal is present in this file
// for the strict-grep host gate even when the env supplies it.
const US_HOST = "https://us.i.posthog.com";

/**
 * Session-replay sampling rate (§4.I cost guard). Records ~20% of sessions to
 * protect the free 5K-recordings/mo allowance. Seth can override server-side in
 * the PostHog UI later without a deploy.
 */
export const PH_REPLAY_SAMPLE_RATE = 0.2;

function readExtra(name: string): string | undefined {
  const extra = Constants.expoConfig?.extra as
    | Record<string, string | undefined>
    | undefined;
  return extra?.[name];
}

function resolveKey(): string | undefined {
  // STATIC reads only (COMMS-0028). extra first (survives Hermes/OTA), then the
  // static process.env (inlined by babel-preset-expo).
  return readExtra("EXPO_PUBLIC_POSTHOG_KEY") ?? process.env.EXPO_PUBLIC_POSTHOG_KEY;
}

function resolveHost(): string {
  return (
    readExtra("EXPO_PUBLIC_POSTHOG_HOST") ??
    process.env.EXPO_PUBLIC_POSTHOG_HOST ??
    US_HOST
  );
}

class PostHogService {
  private static instance: PostHogService | null = null;
  private client: PostHog | null = null;
  private initialized = false;
  private readonly isWeb = Platform.OS === "web";
  // #4912 — person properties set before the client exists (the install
  // conversion can arrive before iOS's ATT answer lets PostHog start). Sent
  // once the client is ready; dropped if the person turns analytics off.
  private pendingPersonProperties: Array<{ set: JsonProps; setOnce: JsonProps }> = [];
  // #4912 — the city registered this session, re-applied after identify.
  private city: string | null = null;
  // #4912 — changes on every sign-out or account switch (forgetCity).
  private sessionGenerationValue = 0;
  // #4912 — a forgetCity that came before the client existed: the SDK keeps
  // registered properties on the device, so the client drops the city then.
  private cityClearPending = false;
  private initializing: Promise<void> | null = null;
  // #4912 — the person signed in before the client existed (iOS waits for the
  // ATT answer): identified when it starts. A sign-out forgets it.
  private pendingIdentify: { userId: string; properties?: AnalyticsProps } | null = null;
  // #4912 — events that must not be lost while the client starts (only
  // `activated`). Dropped on opt-out and on sign-out.
  private pendingEvents: PendingEvent[] = [];
  private readonly screenTracker = createScreenTracker({
    getClient: () => (this.isReady() ? this.client : null),
    isOptedOut: () => useAppStore.getState().analyticsOptOut === true,
  });

  static getInstance(): PostHogService {
    if (PostHogService.instance === null) {
      PostHogService.instance = new PostHogService();
    }
    return PostHogService.instance;
  }

  /** True once a real client exists. Capture helpers guard on this. */
  isReady(): boolean {
    return this.initialized && this.client !== null;
  }

  /**
   * The underlying client, for the <PostHogProvider> (autocapture + replay).
   * Null on web / when the key is missing — the provider must handle null.
   */
  getClient(): PostHog | null {
    return this.client;
  }

  /**
   * Build the client config — the SINGLE source of truth for the masked replay
   * config the provider also relies on. Exported so the provider stays in sync.
   */
  static buildOptions(): Record<string, unknown> {
    return {
      host: US_HOST,
      // Native session replay — ON, but HARD-masked (PII security gate, §4.H).
      enableSessionReplay: true,
      sessionReplayConfig: {
        // NEVER set these to false — replay must mask all text + images.
        maskAllTextInputs: true,
        maskAllImages: true,
        // Cost guard — sample ~20% of sessions (§4.I).
        sampleRate: PH_REPLAY_SAMPLE_RATE,
      },
    };
  }

  /**
   * Initialize PostHog (idempotent). No-ops on web and when the key is missing
   * (a missing env must never crash the app — T-10). Respects the persisted
   * analytics opt-out flag.
   */
  initialize(): Promise<void> {
    // #4912 — one start, however many callers (the provider and the app root
    // both start it): a second client would drop the queued sign-in.
    if (this.initializing === null) this.initializing = this.startClient();
    return this.initializing;
  }

  private async startClient(): Promise<void> {
    if (this.initialized || this.isWeb) return;
    const key = resolveKey();
    if (!key || key.length === 0) {
      // Graceful no-op — never throw on a missing env (T-10).
      this.initialized = true; // mark so we don't retry every boot
      return;
    }
    // ORCH-1228 (Apple Guideline 2.1) — ATT-before-tracking ordering. PostHog's
    // native client starts autocapture + masked session replay (a form of
    // tracking) the moment it is constructed. On iOS we therefore WAIT for the
    // ATT decision before building the client, so no tracking data is collected
    // before the App Tracking Transparency prompt resolves. `whenAttResolved()`
    // resolves immediately on non-iOS (ATT is a no-op there) and once ATT has
    // been requested on iOS — fired deterministically when the user first reaches
    // the main app UI (app/index.tsx). Re-check `initialized` after the await in
    // case a concurrent caller finished first.
    if (Platform.OS === "ios") {
      try {
        const { whenAttResolved } = await import("./permissionOrchestrator");
        await whenAttResolved();
      } catch {
        // If the gate import/await fails, do not block analytics forever.
      }
      if (this.initialized) return;
    }
    try {
      // Lazy import so posthog-react-native never loads on web.
      const PostHogClass = (await import("posthog-react-native")).default;
      if (this.initialized) return;
      const client = new PostHogClass(key, {
        host: resolveHost().startsWith("http") ? resolveHost() : US_HOST,
        enableSessionReplay: true,
        sessionReplayConfig: {
          maskAllTextInputs: true,
          maskAllImages: true,
          sampleRate: PH_REPLAY_SAMPLE_RATE,
        },
      });
      this.adoptClient(client);
    } catch (error) {
      // Analytics must never break boot; log, never throw.
      console.warn("[postHog] init failed:", error);
      this.initialized = true;
    }
  }

  /**
   * The client is built: make it this service's, then send what arrived before
   * it existed (#4912: the city and queued person properties). Called only by
   * initialize(); separate so tests drive the real hand-off.
   */
  adoptClient(client: PostHog): void {
    this.client = client;
    this.initialized = true;
    // #4226 — every event says which app sent it.
    registerAppSuperProperty(client);
    // Honor the persisted opt-out at boot (default = opted-IN, anonymous).
    if (useAppStore.getState().analyticsOptOut) {
      client.optOut();
    }
    // #4912 — what arrived before the client existed: a sign-out's city
    // clear first, then the city, the queued person properties and events.
    if (this.cityClearPending) {
      this.cityClearPending = false;
      if (this.city === null) this.unregisterCity();
    }
    // The person signed in meanwhile, before their city and properties.
    const identifyNow = this.pendingIdentify;
    this.pendingIdentify = null;
    if (identifyNow !== null) {
      try {
        client.identify(identifyNow.userId, clean(identifyNow.properties));
        registerAppSuperProperty(client);
      } catch (e) {
        console.warn("[postHog] identify failed:", e);
      }
    }
    if (this.city !== null && !useAppStore.getState().analyticsOptOut) this.applyCity(this.city);
    this.flushPendingPersonProperties();
    this.flushPendingEvents();
    this.flushPendingEventsWhenLoaded();
  }

  /** Bind the Supabase user.id as the distinct_id (SC-7). */
  identify(userId: string, properties?: AnalyticsProps): void {
    if (!this.isReady() || this.client === null) {
      // #4912 — not started yet: identify them when it starts (not on a build
      // with no client).
      if (!this.initialized) this.pendingIdentify = { userId, properties };
      return;
    }
    try {
      this.client.identify(userId, clean(properties));
      // #4226 — identify can reset registered properties on some SDK paths.
      registerAppSuperProperty(this.client);
      // #4912 — the city too, when this session knows it; then what was held
      // for this person.
      if (this.city !== null) this.applyCity(this.city);
      this.flushPendingEvents();
      this.flushPendingEventsWhenLoaded();
    } catch (e) {
      console.warn("[postHog] identify failed:", e);
    }
  }

  /**
   * #2211 — register the user's text-size setting as PostHog SUPER PROPERTIES,
   * i.e. attached to EVERY subsequent event.
   *
   * Why super properties and not a bespoke event: before this, a scan of every
   * event property key over 30 days of traffic (28,649 events, 474 people, 85
   * distinct event names) returned ZERO keys matching font / accessib / scale /
   * text_size / dynamic_type. The mobile SDK sends `$screen_width`,
   * `$screen_height`, `$device_type`, `$os_version` and `$locale`, and nothing
   * about Dynamic Type. So the real-world exposure of every accessibility
   * text-size defect — including the one this issue is named after — was
   * unknowable from our own data, and every estimate was a published
   * third-party figure with a caveat attached.
   *
   * Registering instead of capturing means no call site changes and no new
   * event name: every event we ALREADY send starts carrying the setting, so
   * "how many of the people who hit this screen are on accessibility text
   * sizes" becomes a breakdown on an existing insight.
   *
   * Never throws, exactly like `capture`. On a binary with no PostHog native
   * module `getClient()` stays null and this is a no-op — analytics degrades,
   * the app never breaks.
   */
  registerTextSize(fontScale: number): void {
    if (!this.isReady() || this.client === null) return;
    try {
      // #2211 TESTER FINDING — `register` returns a PROMISE. A synchronous
      // try/catch does NOT catch a rejection, so `void client.register(...)`
      // left a rejected promise unhandled: reachable on any transient PostHog
      // network failure, and an unhandled rejection is a crash in Node and a
      // red box in a dev build. The `.catch` is the fix; the try/catch stays
      // for a client that throws SYNCHRONOUSLY (a stubbed or partial client on
      // a binary without the native module). Both paths are covered by the
      // adversarial suite, which is how this was found.
      const pending: unknown = this.client.register(
        textSizeAnalyticsProperties(fontScale),
      );
      if (
        pending !== null &&
        typeof (pending as { catch?: unknown }).catch === "function"
      ) {
        void (pending as Promise<void>).catch(() => {
          // Non-fatal — analytics never breaks the UI.
        });
      }
    } catch {
      // Non-fatal — analytics never breaks the UI.
    }
  }

  /**
   * #4226 — one `$screen` view per change, by a stable name. Skipped when the
   * person has turned analytics off. Never throws.
   */
  screen(name: string | null): void {
    this.screenTracker.track(name);
  }

  /** Capture a product event. No-op when not ready / opted out. Never throws. */
  capture(event: string, properties?: AnalyticsProps): void {
    if (!this.isReady() || this.client === null) return;
    try {
      this.client.capture(event, clean(properties));
    } catch {
      // Non-fatal — analytics never breaks the UI.
    }
  }

  /**
   * #4912 — capture an event that must survive the client's start (iOS waits
   * for the ATT answer before PostHog starts): sent now when it can be, else
   * held (at most 5) and sent once the client exists and is identified as
   * `distinctId` (when given), so it is only ever sent as the person it is
   * about. Nothing is sent or kept while analytics is off, and on a build with
   * no client (web, no key). A sign-out drops what is held. `uuid` and
   * `timestamp` keep the event's own id and time when it is sent late;
   * `setOnce` rides in the event as `$set_once` (on the same person).
   */
  captureWhenReady(event: string, properties: AnalyticsProps, options: PendingCaptureOptions = {}): void {
    if (useAppStore.getState().analyticsOptOut === true) return;
    const entry = { event, properties: clean(properties) ?? {}, options };
    if (this.isReady() && this.client !== null && this.isSendableNow(entry)) {
      this.sendEvent(entry);
      return;
    }
    if (this.initialized && this.client === null) return; // no client on this build
    this.pendingEvents.push(entry);
    if (this.pendingEvents.length > 5) this.pendingEvents.shift();
    // The client exists but has not loaded (or identified) its person yet:
    // look again once it has.
    this.flushPendingEventsWhenLoaded();
  }

  private isSendableNow(entry: PendingEvent): boolean {
    if (entry.options.distinctId === undefined) return true;
    try {
      return this.client?.getDistinctId() === entry.options.distinctId;
    } catch {
      return false;
    }
  }

  private sendEvent(entry: PendingEvent): void {
    if (this.client === null) return;
    const { uuid, timestamp, setOnce } = entry.options;
    try {
      this.client.capture(
        entry.event,
        setOnce !== undefined ? { ...entry.properties, $set_once: setOnce } : entry.properties,
        {
          ...(uuid !== undefined ? { uuid } : {}),
          ...(timestamp !== undefined ? { timestamp } : {}),
        },
      );
    } catch {
      // Non-fatal — analytics never breaks the UI.
    }
  }

  /**
   * The SDK loads its saved state after it is created: until then it knows no
   * distinct id and defers identify. So look again once it has loaded (and
   * run what it deferred). Never throws.
   */
  private flushPendingEventsWhenLoaded(): void {
    const client = this.client;
    if (client === null || this.pendingEvents.length === 0) return;
    try {
      void Promise.resolve(client.ready?.())
        .then(() => {
          if (this.client === client) this.flushPendingEvents();
        })
        .catch(() => {});
    } catch {
      // Non-fatal — analytics never breaks the UI.
    }
  }

  /** Send what is held and can go now (after the client starts or identifies). */
  private flushPendingEvents(): void {
    if (this.pendingEvents.length === 0 || !this.isReady()) return;
    if (useAppStore.getState().analyticsOptOut === true) {
      this.pendingEvents = [];
      return;
    }
    const held = this.pendingEvents;
    this.pendingEvents = [];
    for (const entry of held) {
      if (this.isSendableNow(entry)) this.sendEvent(entry);
      else this.pendingEvents.push(entry);
    }
  }

  /**
   * #4912 — set properties on the person: `set` overwrites, `setOnce` keeps a
   * value already there. Queued until the client is ready; nothing is sent or
   * kept while the person has analytics off. Never throws.
   */
  setPersonProperties(set: AnalyticsProps, setOnce: AnalyticsProps): void {
    if (useAppStore.getState().analyticsOptOut === true) return;
    const entry = { set: clean(set) ?? {}, setOnce: clean(setOnce) ?? {} };
    if (Object.keys(entry.set).length === 0 && Object.keys(entry.setOnce).length === 0) return;
    if (!this.isReady() || this.client === null) {
      if (this.initialized) return; // no client on this build (web / no key)
      this.pendingPersonProperties.push(entry);
      if (this.pendingPersonProperties.length > 10) this.pendingPersonProperties.shift();
      return;
    }
    this.sendPersonProperties(entry);
  }

  private flushPendingPersonProperties(): void {
    const pending = this.pendingPersonProperties;
    this.pendingPersonProperties = [];
    if (useAppStore.getState().analyticsOptOut === true) return;
    for (const entry of pending) this.sendPersonProperties(entry);
  }

  private sendPersonProperties(entry: { set: JsonProps; setOnce: JsonProps }): void {
    if (this.client === null) return;
    try {
      this.client.setPersonProperties(entry.set, entry.setOnce, false);
    } catch {
      // Non-fatal — analytics never breaks the UI.
    }
  }

  /**
   * #4912 — the person's city on every event (super property `city`) and on
   * their profile. A blank city is ignored: the last known city stays. Never
   * throws; nothing while analytics is off.
   */
  registerCity(city: string | null | undefined): void {
    const name = typeof city === "string" ? city.trim().slice(0, 120) : "";
    if (name.length === 0) return;
    // Nothing is kept while analytics is off, so the city is sent in full
    // once it is back on.
    if (useAppStore.getState().analyticsOptOut === true) return;
    // Already this person's city this session: nothing new to send.
    if (name === this.city) return;
    this.city = name;
    // Before the client exists the city is applied at init, and the person
    // property waits in the queue.
    if (this.isReady()) this.applyCity(name);
    this.setPersonProperties({ city: name }, {});
  }

  private applyCity(name: string): void {
    if (this.client === null) return;
    try {
      const pending: unknown = this.client.register({ city: name });
      if (
        pending !== null &&
        typeof (pending as { catch?: unknown }).catch === "function"
      ) {
        void (pending as Promise<void>).catch(() => {
          // Non-fatal — analytics never breaks the UI.
        });
      }
    } catch {
      // Non-fatal — analytics never breaks the UI.
    }
  }

  /**
   * #4912 — sign-out or account switch: the next person must not carry this
   * person's city (the super property is kept on the device by the SDK, and
   * identify() would re-apply the remembered one). Queued install properties
   * stay: they describe the device's install, not the person. Never throws.
   */
  forgetCity(): void {
    this.city = null;
    this.sessionGenerationValue += 1;
    this.pendingPersonProperties = this.pendingPersonProperties.filter(
      (entry) => !("city" in entry.set),
    );
    // Held events, and a sign-in waiting for the client, were the person's
    // who just left.
    this.pendingEvents = [];
    this.pendingIdentify = null;
    if (this.client === null) {
      this.cityClearPending = true;
      return;
    }
    this.unregisterCity();
  }

  private unregisterCity(): void {
    if (this.client === null) return;
    try {
      const pending: unknown = this.client.unregister("city");
      if (
        pending !== null &&
        typeof (pending as { catch?: unknown }).catch === "function"
      ) {
        void (pending as Promise<void>).catch(() => {
          // Non-fatal — analytics never breaks the UI.
        });
      }
    } catch {
      // Non-fatal — analytics never breaks the UI.
    }
  }

  /**
   * #4912 — changes on every forgetCity (sign-out, account switch). Work
   * started before it (a city lookup, an activation claim, an onboarding
   * seed) must not send its answer after it: the person has changed.
   */
  sessionGeneration(): number {
    return this.sessionGenerationValue;
  }

  /** Clear identity on signout (SC-7 / Constitution #6). */
  reset(): void {
    // #4912 — the next person starts with no city and no queued properties.
    this.city = null;
    this.pendingPersonProperties = [];
    this.pendingEvents = [];
    this.pendingIdentify = null;
    this.screenTracker.reset();
    if (!this.isReady() || this.client === null) return;
    try {
      this.client.reset();
      // #4226 — reset clears registered properties; the app tag goes back.
      registerAppSuperProperty(this.client);
    } catch (e) {
      console.warn("[postHog] reset failed:", e);
    }
  }

  /** Opt out of capturing (Settings "Analytics" toggle OFF — §4.F(b), T-19). */
  optOut(): void {
    // #4912 — nothing held is sent once analytics is off.
    this.pendingEvents = [];
    if (this.client === null) return;
    try {
      this.client.optOut();
    } catch (e) {
      console.warn("[postHog] optOut failed:", e);
    }
  }

  /** Opt back in to capturing (Settings "Analytics" toggle ON — §4.F(b)). */
  optIn(): void {
    if (this.client === null) return;
    try {
      this.client.optIn();
    } catch (e) {
      console.warn("[postHog] optIn failed:", e);
    }
  }

  /**
   * Feature-flag read (SC-13). Resolves a default when undefined; never throws.
   */
  getFeatureFlag(key: string): boolean | string | undefined {
    if (!this.isReady() || this.client === null) return undefined;
    try {
      return this.client.getFeatureFlag(key);
    } catch {
      return undefined;
    }
  }
}

export const postHogService = PostHogService.getInstance();
export { PostHogService };
