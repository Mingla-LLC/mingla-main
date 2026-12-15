// #4847 B1 (M31): where each file of a Brand group chat sits in the host library (staff with Hosts and Creators
// access only), its stored thumbnail, and the host cards on the brand (Open library).
import { useEffect, useMemo, useState } from "react";
import { listChatFiles } from "../services/hostLibraryService";
import { useLibraryThumbs } from "./useHostLibrary";

export function useChatLibrary(conversationId, enabled, tick = 0) {
  const [state, setState] = useState({ key: null, data: null });
  const key = `${conversationId}:${tick}`;
  useEffect(() => {
    if (!conversationId || !enabled) return undefined;
    let live = true;
    listChatFiles(conversationId).then((data) => { if (live) setState({ key, data }); }, () => { if (live) setState({ key, data: null }); });
    return () => { live = false; };
  }, [conversationId, enabled, key]);
  const data = enabled && state.data ? state.data : null;
  const byFile = useMemo(() => new Map((data?.files || []).map((f) => [f.file_id, f])), [data]);
  const thumbIds = useMemo(() => (data?.files || []).filter((f) => f.has_thumb && f.host_file_id).map((f) => f.host_file_id), [data]);
  const thumbs = useLibraryThumbs(thumbIds);
  return { byFile, thumbs, cards: Array.isArray(data?.cards) ? data.cards : [] };
}
