/**
 * #4931 — which chat is on screen, so its own push does not cover it with a
 * banner. A chat screen registers every id its pushes may carry.
 */

import { useEffect } from "react";

const reading = new Map<string, number>();

export function isReadingChat(id: unknown): boolean {
  return typeof id === "string" && id.length > 0 && reading.has(id);
}

export function registerReadingChat(ids: readonly (string | null | undefined)[]): () => void {
  const added = ids.filter((id): id is string => typeof id === "string" && id.length > 0);
  for (const id of added) reading.set(id, (reading.get(id) ?? 0) + 1);
  return (): void => {
    for (const id of added) {
      const left = (reading.get(id) ?? 1) - 1;
      if (left <= 0) reading.delete(id);
      else reading.set(id, left);
    }
  };
}

export function useReadingChat(...ids: (string | null | undefined)[]): void {
  const key = ids.join("|");
  useEffect(() => registerReadingChat(key.split("|")), [key]);
}
