/**
 * #4764 — keeps polling a started send after the host leaves the screen, and
 * shows the finish toast ("{n} invites sent." / "{n} sent · {k} skipped",
 * action "See guest list"). Module-level on purpose: no screen owns it.
 */
import { fetchInviteSendProgress, type InviteSendProgress } from "../../../services/offeringInviteSendService";
import { useToastStore, nextToastEntryId } from "../../../components/ui/toastStore";
import { deriveProgressView, finishToastMessage } from "./inviteProgressModel";
import { SEE_GUEST_LIST } from "./textEveryoneCopy";

export const INVITE_PROGRESS_POLL_MS = 3_000;
const MAX_POLLS = 1_200; // one hour at 3 s

type Tracker = { timer: ReturnType<typeof setTimeout> | null; polls: number };
const trackers = new Map<string, Tracker>();

export type TrackerDeps = {
  fetch: (eventId: string, clientRequestId: string) => Promise<InviteSendProgress>;
  toast: (message: string, eventId: string) => void;
  intervalMs?: number;
};

export function showInviteFinishToast(message: string, eventId: string): void {
  const store = useToastStore.getState();
  const id = nextToastEntryId();
  store.upsert({
    id,
    kind: "success",
    message,
    onDismiss: () => useToastStore.getState().remove(id),
    action: {
      label: SEE_GUEST_LIST,
      onPress: () => {
        useToastStore.getState().remove(id);
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { router } = require("expo-router") as typeof import("expo-router");
          router.push(`/event/${eventId}/guests` as never);
        } catch {
          // navigation unavailable (tests)
        }
      },
    },
  });
}

const defaultDeps: TrackerDeps = { fetch: fetchInviteSendProgress, toast: showInviteFinishToast };

export function trackInviteSend(eventId: string, clientRequestId: string, deps: TrackerDeps = defaultDeps): void {
  if (!clientRequestId || trackers.has(clientRequestId)) return;
  const t: Tracker = { timer: null, polls: 0 };
  trackers.set(clientRequestId, t);
  const tick = async (): Promise<void> => {
    t.polls += 1;
    try {
      const view = deriveProgressView(await deps.fetch(eventId, clientRequestId));
      if (view?.finished) {
        trackers.delete(clientRequestId);
        deps.toast(finishToastMessage(view), eventId);
        return;
      }
    } catch {
      // transient: keep polling
    }
    if (t.polls >= MAX_POLLS) {
      trackers.delete(clientRequestId);
      return;
    }
    t.timer = setTimeout(() => void tick(), deps.intervalMs ?? INVITE_PROGRESS_POLL_MS);
  };
  t.timer = setTimeout(() => void tick(), deps.intervalMs ?? INVITE_PROGRESS_POLL_MS);
}

export const isTrackingInviteSend = (clientRequestId: string): boolean => trackers.has(clientRequestId);

/** Test seam. */
export function stopAllInviteSendTrackers(): void {
  trackers.forEach((t) => t.timer && clearTimeout(t.timer));
  trackers.clear();
}
