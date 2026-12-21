/**
 * #4969 — what a file card draws (family tile, size, meta line, spoken label).
 * Split from ../chatFiles.ts so only the lazily loaded FileMessageCard carries
 * it. Pure (no React Native).
 */
import { chatDocumentMime, type ChatFileCardState } from "../chatFiles.ts";

export type ChatFileFamily = "pdf" | "word" | "excel" | "powerpoint" | "text";

/** The family a file card draws (from its type, else its name). */
export function chatFileFamily(mimeType: string | null | undefined, fileName?: string | null): ChatFileFamily {
  const mime = chatDocumentMime(mimeType, fileName) ?? "";
  if (mime === "application/pdf") return "pdf";
  if (mime.includes("word") || mime === "application/msword") return "word";
  if (mime.includes("spreadsheet") || mime === "application/vnd.ms-excel") return "excel";
  if (mime.includes("presentation") || mime === "application/vnd.ms-powerpoint") return "powerpoint";
  return "text";
}

/** Design D: the type tile's label and colour. */
export const CHAT_FILE_FAMILY_STYLE: Readonly<Record<ChatFileFamily, { label: string; color: string; name: string }>> = {
  pdf: { label: "PDF", color: "#d92d20", name: "PDF" },
  word: { label: "DOC", color: "#3b82f6", name: "Word document" },
  excel: { label: "XLS", color: "#22c55e", name: "Excel sheet" },
  powerpoint: { label: "PPT", color: "#eb7825", name: "PowerPoint" },
  text: { label: "TXT", color: "#3f3f46", name: "Text file" },
};

/** "2.4 MB", "820 KB", "12 bytes". */
export function formatChatFileSize(bytes: number | null | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The card's one meta line for a state. */
export function chatFileMetaLine(state: ChatFileCardState, sizeBytes: number | null | undefined): string {
  const size = formatChatFileSize(sizeBytes);
  switch (state.kind) {
    case "uploading": {
      const pct = Math.round(state.progress * 100);
      const done = typeof sizeBytes === "number" ? formatChatFileSize(Math.round(sizeBytes * state.progress)) : null;
      return done && size ? `Uploading ${pct}% · ${done} of ${size}` : `Uploading ${pct}%`;
    }
    case "checking":
      return "Checking file…";
    case "refused":
      return "This file couldn't be sent";
    case "failed":
      return "Not sent";
    case "offline":
      return "You're offline";
    case "ready":
      return size ?? "";
    default: {
      const never: never = state;
      return never;
    }
  }
}

/** Accessibility label (design D). */
export function chatFileA11yLabel(family: ChatFileFamily, name: string, sizeBytes: number | null | undefined): string {
  const size = formatChatFileSize(sizeBytes);
  return `${CHAT_FILE_FAMILY_STYLE[family].name}, ${name}${size ? `, ${size}` : ""}. Actions: Open, Share, Save`;
}
