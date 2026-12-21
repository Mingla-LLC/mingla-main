/**
 * #4969 — React.lazy doors to chatMediaChunk.ts. Same props as the real
 * components; they render nothing for the instant the chunk loads (a chat
 * picture, GIF or file card appears a beat later, never a layout jump because
 * every caller reserves the size itself). Props only (I-MOR-0827-PACKAGE-ISOLATION).
 */
import React from "react";

/** One door: loads the shared chunk, shows nothing while it arrives. */
function door<C extends React.ComponentType<any>>(pick: () => Promise<C>): (props: React.ComponentProps<C>) => React.ReactElement {
  const Lazy = React.lazy(() => pick().then((component) => ({ default: component })));
  return (props) => (
    <React.Suspense fallback={null}>
      <Lazy {...props} />
    </React.Suspense>
  );
}

export const LazyGifMessage = door(() => import("./chatMediaChunk.ts").then((m) => m.GifMessage));
export const LazyGifPickerPanel = door(() => import("./chatMediaChunk.ts").then((m) => m.GifPickerPanel));
export const LazyFileMessageCard = door(() => import("./chatMediaChunk.ts").then((m) => m.FileMessageCard));
export const LazyChatImage = door(() => import("./chatMediaChunk.ts").then((m) => m.ChatImage));
