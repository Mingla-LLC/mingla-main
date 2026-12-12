import React, { useId, useLayoutEffect } from 'react';
import { create } from 'zustand';

/**
 * #4832 rework 8 (D1) — WHERE the one share sheet's window is mounted.
 *
 * iOS presents an RN Modal from the window its host view sits in. The provider
 * sits at the app root, so while a full-screen RN Modal is up (the collab
 * deck) the root is already presenting and the share sheet could never show:
 * the card stepped aside, nothing appeared, and the handoff timed out. A
 * full-screen window that can share from inside renders one `ShareSheetHost`;
 * the newest mounted host holds the sheet, otherwise the root does. The sheet
 * is still the provider's (one state, one surface id); only its mount point
 * moves, and only while it has no window (not visible, no store entry). If its
 * host unmounts while the sheet is open (the host's window closed; it waited
 * for this sheet's window to go first) the provider closes the sheet.
 */
export const ROOT_SHARE_SHEET_HOST = 'root';
type ShareSheetHostState = {
  /** Mounted hosts, oldest first. */
  hosts: readonly string[];
  /** The host the provider placed the sheet in. */
  placement: string;
  /** The sheet element, for a host placement only (the root renders it inline). */
  sheet: React.ReactNode;
};
export const useShareSheetHostStore = create<ShareSheetHostState>(() => ({
  hosts: [],
  placement: ROOT_SHARE_SHEET_HOST,
  sheet: null,
}));
export const topShareSheetHost = (state: ShareSheetHostState): string =>
  state.hosts[state.hosts.length - 1] ?? ROOT_SHARE_SHEET_HOST;

/** #4832 rework 8 (D1) — mount inside a full-screen RN Modal that can open the share sheet. */
export function ShareSheetHost(): React.ReactElement {
  const hostId = `share-host:${useId()}`;
  useLayoutEffect(() => {
    useShareSheetHostStore.setState((state) => ({ hosts: [...state.hosts, hostId] }));
    return () => useShareSheetHostStore.setState((state) => ({ hosts: state.hosts.filter((id) => id !== hostId) }));
  }, [hostId]);
  const sheet = useShareSheetHostStore((state) => (state.placement === hostId ? state.sheet : null));
  return <>{sheet}</>;
}
