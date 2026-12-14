// #4847 B1: a hidden file input (the library's accepted types) and a function that opens it.
import { useRef } from "react";
import { ACCEPT } from "../lib/hostLibraryModel";

/** A hidden file input and a function that opens it. */
export function usePicker(onFiles) {
  const ref = useRef(null);
  const input = (
    <input ref={ref} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true" accept={ACCEPT}
      onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
  );
  return { input, open: () => ref.current?.click() };
}

