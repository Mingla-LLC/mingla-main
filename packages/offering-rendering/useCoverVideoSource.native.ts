import { useMemo } from "react";

import { type CoverVideoSource, nativeCoverSource } from "./coverVideoCache";

// META-ORCH-1270 Phase 3 (Vector A/C) — cover-video source hook, NATIVE variant
// (iOS/Android; Metro picks this over the .ts sibling on native).
// issue #4921 — the source carries `useCaching: false`: covers stream and are
// never saved to the phone's disk.
//
// The source is only ATTACHED to the player when the cover is meant to play
// (EventCoverNativeVideo's source-defer), so a paused / off-screen / grid cover
// still fetches zero bytes.
export function useCoverVideoSource(
  remoteUri: string | null | undefined,
): CoverVideoSource {
  return useMemo(() => nativeCoverSource(remoteUri), [remoteUri]);
}
