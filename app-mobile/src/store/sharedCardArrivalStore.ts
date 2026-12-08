import { create } from 'zustand';
import type { ContentShareSharedBy } from '../services/contentShareService';

/**
 * #4814 — one pending "a shared card arrived" hand-off from the /s/<code>
 * route to the deck shell. Client UI state only: the card itself is read from
 * the server by SharedCardArrivalHost. A new `open` replaces the old one.
 */
export type SharedCardArrival = {
  code: string;
  kind: 'place' | 'curated';
  sharedBy: ContentShareSharedBy | null;
  /** 'resume' when the link was saved through sign-in and onboarding. */
  arrival: 'direct' | 'resume';
};

interface SharedCardArrivalState {
  pending: SharedCardArrival | null;
  open: (arrival: SharedCardArrival) => void;
  clear: () => void;
}

export const useSharedCardArrivalStore = create<SharedCardArrivalState>((set) => ({
  pending: null,
  open: (arrival) => set({ pending: arrival }),
  clear: () => set({ pending: null }),
}));

/** Imperative helpers (safe to call outside React). */
export const openSharedCardArrival = (arrival: SharedCardArrival): void =>
  useSharedCardArrivalStore.getState().open(arrival);
export const clearSharedCardArrival = (): void =>
  useSharedCardArrivalStore.getState().clear();
