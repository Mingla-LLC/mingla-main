// Issue #4255 — the address side of the panels (components/ui/PanelStack).
//
// A page passes its own address (useHashQuery) and gets:
//   side        panel two from `side=<kind>:<id>`, or null
//   third       #4677: panel three from `third=<kind>:<id>` (only while panel
//               two is open), or null
//   trail       the items panel two showed before, for its Back button
//   thirdTrail  #4677: the same for panel three
//   openSide    open an item in panel two (a new history entry, so the
//               browser's Back closes it again); panel three closes. With
//               { fresh: true } (#4677: a row in a panel-one list) it
//               replaces panel two with no Back trail
//   openFrom    #4677: open an item from a link in panel `slot`: from the page
//               or panel one it opens panel two; from panel two or three it
//               opens panel three (from three it keeps a Back trail)
//   closeSide   close panel two (and panel three with it)
//   closeThird  #4677: close panel three
//   back        show the item panel two showed before (panel three closes)
//   backThird   #4677: show the item panel three showed before
//   backTo      #4270 W7: pop the trail back to one of its entries (the
//               breadcrumb), in one step
//   titles      what each panel is called (its Drawer says), for Back words
// Panel one stays exactly as the page names it, so what is typed there is
// never touched by any of this.
//
// #4270 W7: `{ kinds }` names what this page's panel can show (a Brand group
// also opens a brand's Calendar); every other page keeps SIDE_KINDS.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SIDE_KINDS, cleanSide, parseSide, parseThird, popTrail, pushTrail, sameSide, targetSlot, withSide, withThird } from "../lib/panelStack";

/** Keep a trail in step with an address that changed by itself (Back, a pasted link). */
function useTrailSync(key, setList) {
  useEffect(() => {
    setList((list) => {
      if (!key) return list.length ? [] : list;
      const last = list[list.length - 1];
      if (last && `${last.side.kind}:${last.side.id}` === key) return list.slice(0, -1);
      return list;
    });
  }, [key, setList]);
}

export function usePanelStack(search, setSearch, { kinds = SIDE_KINDS } = {}) {
  const side = useMemo(() => parseSide(search, kinds), [search, kinds]);
  const third = useMemo(() => parseThird(search, kinds), [search, kinds]);
  const searchRef = useRef(search);
  useEffect(() => {
    searchRef.current = search;
  }, [search]);
  const titles = useRef({ 1: "", 2: "", 3: "" });
  const [trail, setTrail] = useState([]);
  const [thirdTrail, setThirdTrail] = useState([]);

  useTrailSync(side ? `${side.kind}:${side.id}` : "", setTrail);
  useTrailSync(third ? `${third.kind}:${third.id}` : "", setThirdTrail);

  const openSide = useCallback(
    (next, { fresh = false } = {}) => {
      const clean = cleanSide(next, kinds);
      if (!clean) return;
      const current = parseSide(searchRef.current, kinds);
      if (sameSide(current, clean, kinds)) return;
      setTrail((list) => (fresh ? [] : pushTrail(list, current ? { side: current, title: titles.current[2] } : null, clean, kinds)));
      setThirdTrail([]);
      setSearch(withThird(withSide(searchRef.current, clean, kinds), null, kinds));
    },
    [setSearch, kinds]
  );

  // #4677: a link in panel two opens panel three fresh; a link in panel three
  // replaces it and keeps a Back trail.
  const openThird = useCallback(
    (next, fromThird) => {
      const clean = cleanSide(next, kinds);
      if (!clean) return;
      const two = parseSide(searchRef.current, kinds);
      if (!two) { openSide(clean); return; }
      if (sameSide(two, clean, kinds)) return;
      const current = parseThird(searchRef.current, kinds);
      if (sameSide(current, clean, kinds)) return;
      setThirdTrail((list) => (fromThird ? pushTrail(list, current ? { side: current, title: titles.current[3] } : null, clean, kinds) : []));
      setSearch(withThird(searchRef.current, clean, kinds));
    },
    [setSearch, kinds, openSide]
  );

  const openFrom = useCallback(
    (slot, next) => (targetSlot(slot) === 3 ? openThird(next, Number(slot) === 3) : openSide(next)),
    [openSide, openThird]
  );

  const closeSide = useCallback(() => {
    setTrail([]);
    setThirdTrail([]);
    if (parseSide(searchRef.current, kinds)) setSearch(withThird(withSide(searchRef.current, null, kinds), null, kinds), { replace: true });
  }, [setSearch, kinds]);

  const closeThird = useCallback(() => {
    setThirdTrail([]);
    if (parseThird(searchRef.current, kinds)) setSearch(withThird(searchRef.current, null, kinds), { replace: true });
  }, [setSearch, kinds]);

  const trailRef = useRef(trail);
  useEffect(() => {
    trailRef.current = trail;
  }, [trail]);
  const thirdTrailRef = useRef(thirdTrail);
  useEffect(() => {
    thirdTrailRef.current = thirdTrail;
  }, [thirdTrail]);

  const back = useCallback(() => {
    const { trail: rest, back: entry } = popTrail(trailRef.current);
    setTrail(rest);
    setThirdTrail([]);
    if (entry) setSearch(withThird(withSide(searchRef.current, entry.side, kinds), null, kinds), { replace: true });
  }, [setSearch, kinds]);

  const backThird = useCallback(() => {
    const { trail: rest, back: entry } = popTrail(thirdTrailRef.current);
    setThirdTrail(rest);
    if (entry) setSearch(withThird(searchRef.current, entry.side, kinds), { replace: true });
  }, [setSearch, kinds]);

  // The breadcrumb: show trail[index] again, dropping it and everything after.
  const backTo = useCallback((index) => {
    const list = trailRef.current;
    if (!Number.isInteger(index) || index < 0 || index >= list.length) return;
    const entry = list[index];
    setTrail(list.slice(0, index));
    setThirdTrail([]);
    setSearch(withThird(withSide(searchRef.current, entry.side, kinds), null, kinds), { replace: true });
  }, [setSearch, kinds]);

  const links = useMemo(() => ({ openSide, openFrom }), [openSide, openFrom]);
  return { side, third, trail, thirdTrail, setTrail, openSide, openFrom, closeSide, closeThird, back, backThird, backTo, titles, links };
}
