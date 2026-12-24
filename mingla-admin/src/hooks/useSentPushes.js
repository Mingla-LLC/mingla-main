// Issue #4931 — the Sent list: 50 at a time, newest first. A new filter or
// word starts again; what is on screen stays until the answer comes, and an
// answer to an older question is dropped.
import { useCallback, useEffect, useRef, useState } from "react";
import { addSentPage } from "../lib/pushPage";
import { getSentPushes } from "../services/communicationsService";

export function useSentPushes({ who, search, enabled }) {
  const [state, setState] = useState({ status: "loading", items: null, next: null, loadingMore: false, moreFailed: false });
  const [tick, setTick] = useState(0);
  const [words, setWords] = useState(search);
  const asked = useRef(0);

  useEffect(() => {
    const wait = setTimeout(() => setWords(search), 250);
    return () => clearTimeout(wait);
  }, [search]);

  const ask = useCallback((after) => getSentPushes({ audience: who === "everyone" ? null : who, search: words, after }), [who, words]);

  useEffect(() => {
    if (!enabled) return;
    const mine = ++asked.current;
    // Nobody sends the team a push by hand, and the server has no such list.
    const read = who === "team" ? Promise.resolve({ items: [], next: null }) : ask(null);
    read.then(
      (page) => { if (asked.current === mine) setState({ status: "ready", items: page.items, next: page.next, loadingMore: false, moreFailed: false }); },
      () => { if (asked.current === mine) setState((s) => ({ ...s, status: "error" })); }
    );
  }, [ask, enabled, tick, who]);

  const retry = useCallback(() => { setState((s) => ({ ...s, status: s.items ? "refreshing" : "loading" })); setTick((t) => t + 1); }, []);
  const more = useCallback(() => {
    const mine = asked.current;
    setState((s) => ({ ...s, loadingMore: true, moreFailed: false }));
    ask(state.next).then(
      (page) => { if (asked.current === mine) setState((s) => ({ ...s, items: addSentPage(s.items, page.items), next: page.next, loadingMore: false })); },
      () => { if (asked.current === mine) setState((s) => ({ ...s, loadingMore: false, moreFailed: true })); }
    );
  }, [ask, state.next]);

  return { ...state, retry, more };
}
