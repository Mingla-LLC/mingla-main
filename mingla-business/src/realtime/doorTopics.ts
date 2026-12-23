// Issue #4943 step B, slice B13, group 4 — the Supabase side of the Host door live-update manager
// (./doorLive.ts): the kill-switch read, the access check, the token, and one shared private
// channel per door topic however many screens listen to it.
//
// supabase.channel(name) hands back the EXISTING channel for a repeated name, and adding a
// listener to an already-subscribed channel throws, so the guest list and the door screen of the
// same event share one channel here; the last listener to leave closes it, and a reopen of the same
// topic waits for that removal to finish.
//
// Sign-out stops every door manager at once (stopAllDoorLive), before any screen unmounts; a new
// sign-in lets screens open them again.

import { supabase } from "../services/supabase";
import {
  DOOR_LIVE_FLAG,
  acquireDoorLive,
  allowDoorLive,
  stopAllDoorLive,
  type DoorLive,
  type DoorLiveKind,
} from "./doorLive";

type RealtimeChannel = ReturnType<typeof supabase.channel>;

/** Only an explicit false turns the door broadcast off; missing or unreadable means on. */
export const readDoorLiveFlag = async (): Promise<boolean> => {
  const { data, error } = await supabase
    .from("feature_flags")
    .select("is_enabled")
    .eq("flag_key", DOOR_LIVE_FLAG)
    .maybeSingle<{ is_enabled: boolean }>();
  if (error !== null || data === null) return true;
  return data.is_enabled !== false;
};

/** The door topics of this event the signed-in person may receive (the policies' own checks). */
export const readableDoorTopics = async (eventId: string): Promise<DoorLiveKind[]> => {
  const { data, error } = await supabase.rpc("realtime_event_door_topics_for_caller", {
    p_event_id: eventId,
  });
  if (error) throw error;
  return Array.isArray(data)
    ? data.filter((k): k is DoorLiveKind => k === "roster" || k === "door")
    : [];
};

interface SharedTopic {
  channel: RealtimeChannel | null;
  listeners: Set<Listener>;
  /** The last status the channel reported, replayed to a listener that joins late. */
  status: string | null;
}
interface Listener {
  onMessage: (event: string, payload: unknown) => void;
  onStatus: (status: string, error?: string) => void;
}

const topics = new Map<string, SharedTopic>();
const removals = new Map<string, Promise<unknown>>();

const subscribeShared = (topic: string, shared: SharedTopic): void => {
  const channel = supabase
    .channel(topic, { config: { private: true } })
    .on("broadcast", { event: "*" }, (message: { event?: string; payload?: unknown }) => {
      if (topics.get(topic) !== shared) return;
      const event = String(message?.event ?? "");
      for (const l of [...shared.listeners]) {
        try {
          l.onMessage(event, message?.payload);
        } catch {
          // one screen's handler never breaks another's
        }
      }
    })
    .subscribe((status: string, err?: Error) => {
      if (topics.get(topic) !== shared) return;
      shared.status = status;
      for (const l of [...shared.listeners]) {
        try {
          l.onStatus(status, err?.message);
        } catch {
          // as above
        }
      }
    });
  shared.channel = channel;
};

/** Opens (or joins) the shared private channel of a door topic; returns this listener's leave. */
export const openDoorTopic = (
  topic: string,
  onMessage: (event: string, payload: unknown) => void,
  onStatus: (status: string, error?: string) => void,
): (() => void) => {
  const listener: Listener = { onMessage, onStatus };
  let shared = topics.get(topic);
  if (shared === undefined) {
    const created: SharedTopic = { channel: null, listeners: new Set(), status: null };
    topics.set(topic, created);
    shared = created;
    const pending = removals.get(topic);
    const open = (): void => {
      if (topics.get(topic) === created && created.channel === null && created.listeners.size > 0) {
        subscribeShared(topic, created);
      }
    };
    shared.listeners.add(listener);
    if (pending !== undefined) void pending.then(open, open);
    else open();
  } else {
    shared.listeners.add(listener);
    // A screen that joins an already-joined topic gets its own catch-up.
    if (shared.status === "SUBSCRIBED") {
      const s = shared;
      void Promise.resolve().then(() => {
        if (s.listeners.has(listener) && s.status === "SUBSCRIBED") onStatus("SUBSCRIBED");
      });
    }
  }
  const mine = shared;
  let left = false;
  return (): void => {
    if (left) return;
    left = true;
    mine.listeners.delete(listener);
    if (mine.listeners.size > 0 || topics.get(topic) !== mine) return;
    topics.delete(topic);
    const channel = mine.channel;
    mine.channel = null;
    if (channel === null) return;
    const leaving = Promise.resolve(supabase.removeChannel(channel)).catch(() => undefined);
    removals.set(topic, leaving);
    void leaving.then(() => {
      if (removals.get(topic) === leaving) removals.delete(topic);
    });
  };
};

let signOutWatched = false;
const watchSignOut = (): void => {
  if (signOutWatched) return;
  try {
    supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") stopAllDoorLive();
      if (event === "SIGNED_IN") allowDoorLive();
    });
    signOutWatched = true;
  } catch {
    // No auth events (tests): the screens' unmount still closes their topics.
  }
};

/**
 * Starts the door broadcast for one event and kind (the guest list: "roster"; the Scan to pay
 * screen: "door"). Returns the manager (for notePostgres) and its release.
 */
export const startDoorLive = (input: {
  eventId: string;
  kind: DoorLiveKind;
  onChange: (id: string) => void;
  onCatchUp: () => void;
  isFresh?: () => boolean;
}): { live: DoorLive; release: () => void } => {
  watchSignOut();
  return acquireDoorLive({
    eventId: input.eventId,
    kind: input.kind,
    isEnabled: readDoorLiveFlag,
    canReceive: readableDoorTopics,
    prepareAuth: async () => {
      const { data } = await supabase.auth.getSession();
      await supabase.realtime.setAuth(data.session?.access_token ?? null);
    },
    subscribeTokenRefresh: (onToken) => {
      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if ((event === "TOKEN_REFRESHED" || event === "SIGNED_IN") && session?.access_token) {
          onToken(session.access_token);
        }
      });
      return () => data.subscription.unsubscribe();
    },
    setAuthToken: (token) => supabase.realtime.setAuth(token),
    openChannel: openDoorTopic,
    onChange: input.onChange,
    onCatchUp: input.onCatchUp,
    isFresh: input.isFresh,
    // Loaded on first report (every 10 min at most), so the roster and door hooks stay light.
    report: (event, props) => {
      void import("../services/postHogService")
        .then((m) => m.postHogService.capture(event, props))
        .catch(() => undefined);
    },
  });
};

/** Tests and diagnostics: the shared door topics open now and their listener counts. */
export const openDoorTopics = (): Record<string, number> =>
  Object.fromEntries([...topics].map(([t, s]) => [t, s.listeners.size]));
