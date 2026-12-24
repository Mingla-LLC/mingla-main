/** WEB SHIM for activeChat (#4931): no push banner to hold back on web. Keep the export names in step. */

export function isReadingChat(_id: unknown): boolean {
  return false;
}

export function registerReadingChat(_ids: readonly (string | null | undefined)[]): () => void {
  return (): void => {};
}

export function useReadingChat(..._ids: (string | null | undefined)[]): void {}
