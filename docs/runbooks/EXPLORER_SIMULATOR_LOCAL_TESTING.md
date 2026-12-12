# Explorer simulator testing against a local stack

How to drive the Explorer app (`app-mobile`) on an iOS simulator against a **local** Supabase stack without any test traffic reaching production services. Use it for every device check that creates accounts, shares, sends or links.

The native build itself is `docs/IOS_DEV_BUILD_REBUILD_RUNBOOK.md`; this runbook covers what the build talks to.

## The rule

Local test user ids must never reach a production service. Several SDKs in the app are configured with **production keys in source**: OneSignal (`src/services/oneSignalService.ts`), RevenueCat (`src/services/revenueCatService.ts`), Sentry (`app/_layout.tsx`), plus AppsFlyer and PostHog. If you run a dev build against a local stack with them live, signing in as a throwaway local user can create a real OneSignal subscription, a RevenueCat anonymous customer, or Sentry events in production for an id that does not exist there. #4832 found this after two test rounds: the junk records had to be reported for deletion.

## 1. Stub the production SDKs (scratch only, never committed)

Point Metro at a scratch config **outside the repo** with `EXPO_OVERRIDE_METRO_CONFIG=/path/to/scratch/metro.config.js`. It loads the app's own `metro.config.js` and adds `resolver.resolveRequest` entries that swap these modules for no-op stubs in the same scratch folder:

| Module | The stub must |
|---|---|
| `react-native-onesignal` | Export `OneSignal` whose `initialize`, `login`, `logout`, `Notifications.*`, `InAppMessages.*`, `User.*` are no-ops (and log one `[OS-STUB]` line) |
| `react-native-purchases` (and `react-native-purchases-ui` if loaded) | Export `configure`, `logIn`, `logOut`, `getCustomerInfo`, `getOfferings` resolving empty values, with `LOG_LEVEL` constants |
| `@sentry/react-native` | Export `init`, `wrap` (returns the component), `captureException`, `captureMessage`, `addBreadcrumb`, `setUser`, `withScope` as no-ops |
| `react-native-appsflyer` | `initSdk`, `logEvent` and friends as no-ops (log `[AF-STUB] <event>` so analytics can still be read) |

PostHog stays off when `EXPO_PUBLIC_POSTHOG_KEY` is unset. Do not set it locally.

Check before testing: search the served bundle (`curl -s "http://localhost:<port>/index.bundle?platform=ios&dev=true" > /tmp/bundle.js`) for the stub markers, and confirm it has no production Supabase URL.

## 2. Point the app at the local stack

Set these only in the Metro process environment, never in a committed file:

- `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`: the local stack (its own colima profile and ports; never 55321/55322 unless you started them and verified they are yours).
- `EXPO_PUBLIC_CONTENT_SHARE_ORIGIN=http://127.0.0.1:<port>`: a local responder for `GET /api/content-share/<code>` that wraps `createContentShareDataHandler()` from `mingla-business/api/content-share-data.js` over the local stack (#4832 R-9). Dev builds read shares from it; Release builds always read production and ignore it. Confirm the app logs `[content-share] read origin local`. If it logs `production`, stop.
- The share readiness check (`GET /api/content-share-readiness/<code>/<n>`, in `packages/sharing`) and the share poster image (`/og/s/<code>`) are separate requests to `https://usemingla.com`. The readiness URL is hard-coded in `packages/sharing/index.js` and ignores `EXPO_PUBLIC_CONTENT_SHARE_ORIGIN`, so add it to the scratch Metro stubs (or a scratch fetch shim) that rewrite it to the local responder, then confirm no request to `usemingla.com` appears while sharing. A #4832 run on 2026-12-12 sent one read-only readiness GET for a local code to production before it was redirected.

## 3. Deep links on the simulator

- Deliver share links with the custom scheme: `xcrun simctl openurl booted "com.mingla.app.v2://s/<localCode>"`.
- **Never** `openurl` an `https://usemingla.com/...` link on a simulator: without the associated-domains entitlement it opens Safari and hits production.
- Cold start: `xcrun simctl terminate booted com.mingla.app.v2` first.

## 4. Hygiene

- Throwaway local accounts only; use the demo brands (Harmattan Club, Lantern Room) for anything a host would see.
- Your own Metro cache (`--max-workers`, a private `TMPDIR` or `--reset-cache` on your own cache). Never `--clear` the shared default cache.
- One simulator at a time. Shut down the simulator, Metro, the responder and the stack when done, and restore the Docker context.
- If a run went out without the stubs, say so on the issue with the user ids involved, so the production records can be found and removed.
