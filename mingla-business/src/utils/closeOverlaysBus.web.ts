/** WEB SHIM for closeOverlaysBus (#4931): no push is tapped on web. Keep the export names in step. */

export function closeAllOverlays(): void {}

export function useCloseOnPushTap(_visible: boolean, _close: (() => void) | undefined): void {}
