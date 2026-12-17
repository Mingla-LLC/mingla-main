/**
 * #4931 N1: the signed-in team member's "Mute notifications" switch for a
 * brand Guest chat. Reads their own participant row; a change shows at once,
 * and on failure it goes back and tells them ("Couldn't change notifications.
 * Try again."). Mute survives a restart because it lives on the server.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { fetchMyGuestChatMuted, setMyGuestChatMuted } from "../services/groupChatService";
import { showAlert } from "../components/ui/showAlert";

export const GUEST_CHAT_MUTE_FAILED = "Couldn't change notifications. Try again.";

export interface GuestChatMute {
  /** null while loading or when the read failed. */
  muted: boolean | null;
  saving: boolean;
  error: string | null;
  setMuted: (value: boolean) => Promise<void>;
}

export function useGuestChatMute(conversationId: string | null): GuestChatMute {
  const [muted, setMutedState] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(conversationId);
  current.current = conversationId;

  useEffect(() => {
    let live = true;
    setMutedState(null);
    setError(null);
    if (conversationId === null) return undefined;
    Promise.resolve()
      .then(() => fetchMyGuestChatMuted(conversationId))
      .then((value) => {
        if (live) setMutedState(value);
      })
      .catch((err: unknown) => {
        console.warn("[useGuestChatMute] read failed", err);
        if (live) setError("Couldn't load your notification setting.");
      });
    return () => {
      live = false;
    };
  }, [conversationId]);

  const setMuted = useCallback(async (value: boolean): Promise<void> => {
    const id = current.current;
    if (id === null || saving) return;
    const previous = muted;
    setMutedState(value);
    setSaving(true);
    try {
      const result = await setMyGuestChatMuted(id, value);
      if (result.error !== null) throw new Error(result.error);
    } catch (err) {
      console.warn("[useGuestChatMute] write failed", err);
      if (current.current === id) setMutedState(previous);
      showAlert(GUEST_CHAT_MUTE_FAILED, undefined, undefined, { kind: "warn" });
    } finally {
      setSaving(false);
    }
  }, [muted, saving]);

  return { muted, saving, error, setMuted };
}
