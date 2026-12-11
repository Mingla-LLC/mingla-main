// Issue #4847 P9 (S29.7, Seth 11 Dec) — a call transcript as speaker-labelled
// lines. The transcript job writes one turn per line, "Host: …" or
// "Mingla: …"; a line with no label continues the turn before it.
const LABEL = /^\s*(Host|Mingla|Caller|Agent|Speaker \d{1,2})\s*:\s*(.*)$/i;

/** [{ speaker: "Host" | "Mingla" | "", text }] in order; blank lines dropped. */
export function transcriptLines(text) {
  const out = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(LABEL);
    if (m) {
      const who = m[1].toLowerCase();
      const speaker = who === "host" || who === "caller" ? "Host" : who === "mingla" || who === "agent" ? "Mingla" : m[1];
      out.push({ speaker, text: m[2] });
    } else if (out.length) {
      out[out.length - 1].text = `${out[out.length - 1].text} ${line}`.trim();
    } else {
      out.push({ speaker: "", text: line });
    }
  }
  return out;
}
