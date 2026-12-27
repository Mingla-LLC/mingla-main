// Issue #4931 — the Push page's messages (rules in lib/pushMessages.js), tied to
// the page and its drawers: leaving either takes its errors with it.
import { useEffect, useMemo } from "react";
import { useToast } from "../../context/ToastContext";
import { pushMessages } from "../../lib/pushMessages";

/** One set for the page; the drawers get it as `messages`. */
export function usePushMessages() {
  const { addToast, removeToast } = useToast();
  const messages = useMemo(() => pushMessages(addToast, removeToast), [addToast, removeToast]);
  useEffect(() => { messages.arrive(); return messages.leave; }, [messages]);
  return messages;
}

/** Closing a drawer takes its errors with it. */
export function useClearOnClose(messages) {
  const { clear } = messages;
  useEffect(() => clear, [clear]);
}
