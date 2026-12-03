/**
 * #4734 states section ("Thread · message not sent"): what you send shows in
 * the thread at once as your own bubble, "Sending" under it. If it fails it
 * stays where it was typed with "Not sent." and Retry; nothing is lost and
 * nothing fails silently (Constitution 3). Once delivered it waits for the real
 * message (its id) to arrive in the thread, then steps aside, so the bubble
 * never blinks out between the send and the re-read.
 *
 * The hook owns only this screen-local, unsent state; the thread itself stays
 * server state (React Query) in each screen.
 */
import { useCallback, useMemo, useRef, useState } from "react";

export interface HostChatOutboxItem<P> {
  /** Stable per message: the idempotency key a retry sends again. */
  key: string;
  payload: P;
  createdAt: string;
  status: "sending" | "failed" | "delivered";
  /** The delivered message's id; the item leaves once that id is in the thread. */
  sentId: string | null;
}

/** Pure: the items still to draw, given the ids the thread has now. */
export function pendingOutbox<P>(
  items: readonly HostChatOutboxItem<P>[],
  arrivedIds: ReadonlySet<string>,
): HostChatOutboxItem<P>[] {
  return items.filter((item) => item.sentId === null || !arrivedIds.has(item.sentId));
}

export interface HostChatOutbox<P> {
  /** Unsent, failed and delivered-but-not-yet-arrived items, oldest first. */
  items: HostChatOutboxItem<P>[];
  submit: (payload: P, key: string) => void;
  retry: (key: string) => void;
}

/**
 * @param deliver sends one item and resolves with the new message's id (or
 *   null when the server does not say). It must reject on any failure.
 * @param arrivedIds the ids of the messages the thread holds now.
 */
export function useHostChatOutbox<P>(
  deliver: (payload: P, key: string) => Promise<string | null>,
  arrivedIds: ReadonlySet<string>,
): HostChatOutbox<P> {
  const [items, setItems] = useState<HostChatOutboxItem<P>[]>([]);
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const update = useCallback((key: string, next: Partial<HostChatOutboxItem<P>>): void => {
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...next } : item)));
  }, []);

  const run = useCallback((key: string, payload: P): void => {
    deliverRef.current(payload, key).then(
      (sentId) => {
        // Without an id there is nothing to wait for: the re-read shows it.
        if (sentId === null) setItems((current) => current.filter((item) => item.key !== key));
        else update(key, { status: "delivered", sentId });
      },
      () => update(key, { status: "failed" }),
    );
  }, [update]);

  const submit = useCallback((payload: P, key: string): void => {
    setItems((current) => [...current, { key, payload, createdAt: new Date().toISOString(), status: "sending", sentId: null }]);
    run(key, payload);
  }, [run]);

  const retry = useCallback((key: string): void => {
    const item = itemsRef.current.find((candidate) => candidate.key === key);
    if (!item || item.status !== "failed") return;
    update(key, { status: "sending" });
    run(key, item.payload);
  }, [run, update]);

  const visible = useMemo(() => pendingOutbox(items, arrivedIds), [items, arrivedIds]);
  return { items: visible, submit, retry };
}
