import type { SendMessageArgs } from "../agentChatService";
import { laneEdgeEndpoint, supabase } from "../supabase";
import {
  type AriStreamCallbacks,
  type AriStreamSendResult,
  sendAriStreamTurnWithFetch,
} from "./ariStreamTransport.ts";

export {
  ariNextStreamWord,
  ariStreamDraftKey,
  ariStreamFloorAfterActivity,
  parseAriSseFrames,
  reduceAriStreamDrafts,
  sendAriStreamTurnWithFetch,
} from "./ariStreamTransport.ts";
export type {
  AriStreamCallbacks,
  AriStreamDependencies,
  AriStreamDraft,
  AriStreamEvent,
  AriStreamFetch,
  AriStreamSendResult,
} from "./ariStreamTransport.ts";

export async function sendAriStreamTurn(
  args: SendMessageArgs,
  callbacks: AriStreamCallbacks = {},
): Promise<AriStreamSendResult> {
  if (!laneEdgeEndpoint) {
    return {
      response: {
        kind: "error",
        code: "EDGE_UNAVAILABLE",
        message: "Ari couldn't respond — try again",
      },
      transport: "json",
    };
  }
  // Expo Router eagerly evaluates native route dependencies at boot. Load the
  // streaming fetch implementation only when the owner actually sends a turn.
  const { fetch: expoFetch } = await import("expo/fetch");
  return sendAriStreamTurnWithFetch(args, callbacks, {
    fetchImpl: (input, init) =>
      expoFetch(input, {
        ...init,
        // DOM RequestInit permits null; expo/fetch's native body contract does
        // not. This sender always supplies JSON, but keep the adapter total.
        body: init.body ?? undefined,
        signal: init.signal ?? undefined,
      }),
    functionsUrl: laneEdgeEndpoint.functionsUrl,
    anonKey: laneEdgeEndpoint.anonKey,
    defaultHeaders: laneEdgeEndpoint.headers,
    accessToken: async (refresh) => {
      const result = refresh
        ? await supabase.auth.refreshSession()
        : await supabase.auth.getSession();
      return result.data.session?.access_token ?? null;
    },
  });
}
