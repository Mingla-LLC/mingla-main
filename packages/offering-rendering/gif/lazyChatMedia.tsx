/**
 * #4969 — React.lazy doors to chatMediaChunk.ts. Same props as the real
 * components; they render nothing for the instant the chunk loads (a chat
 * picture, GIF or file card appears a beat later, never a layout jump because
 * every caller reserves the size itself). Props only (I-MOR-0827-PACKAGE-ISOLATION).
 */
import React from "react";

type Chunk = typeof import("./chatMediaChunk.ts");

/** One door: loads the shared chunk, shows nothing while it arrives. */
function door<K extends keyof Chunk>(key: K): (props: React.ComponentProps<Chunk[K] & React.ComponentType<any>>) => React.ReactElement {
  const Lazy = React.lazy(() => import("./chatMediaChunk.ts").then((m) => ({ default: m[key] as React.ComponentType<any> })));
  return (props) => (
    <React.Suspense fallback={null}>
      <Lazy {...props} />
    </React.Suspense>
  );
}

export const LazyGifMessage = door("GifMessage");
export const LazyGifPickerPanel = door("GifPickerPanel");
export const LazyFileMessageCard = door("FileMessageCard");
export const LazyChatImage = door("ChatImage");
