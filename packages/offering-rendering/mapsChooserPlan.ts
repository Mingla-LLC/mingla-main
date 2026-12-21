/**
 * #4969 (item 9) — what one "Open in maps" tap does, decided in one pure place
 * (`useMapsChooser` acts on it; the Deno suite pins it).
 *
 *   no openable app          → "host"    the host's own unavailable path speaks
 *   web (default policy)     → "google"  Google Maps in a new tab
 *   exactly one app          → "direct"  Android's geo: intent = the OS chooser
 *   two+ on iOS (default)    → "sheet"   the system "Open in" action sheet
 *   two+ otherwise           → "dialog"  the in-page chooser dialog
 */
export type MapsOpenPlan = "host" | "google" | "direct" | "sheet" | "dialog";

export function mapsOpenPlan(input: {
  choiceCount: number;
  platform: string;
  present: "action-sheet" | "dialog";
  web: "google" | "ask";
}): MapsOpenPlan {
  if (input.choiceCount === 0) return "host";
  if (input.platform === "web" && input.web === "google") return "google";
  if (input.choiceCount === 1) return "direct";
  return input.platform === "ios" && input.present === "action-sheet" ? "sheet" : "dialog";
}
