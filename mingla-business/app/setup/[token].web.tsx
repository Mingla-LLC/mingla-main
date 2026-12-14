// orch-strict-grep-allow safearea-on-fullscreen-routes — web-only page on host.usemingla.com (#4847 S10); it never renders in the native stack (the native sibling renders not-found), so there is no status bar to clear.
/**
 * /setup/{token} — #4847 S10 the host's "What we need" upload page (SC-51).
 *
 * ANON ROUTE: `/setup/` is on PUBLIC_BUYER_ROUTE_PREFIXES (coldLoadAuthGates.ts), so the root
 * layout never sends the host to sign-in. NO useAuth here: the token in the path is the only key,
 * checked by its hash in the database (host-setup-upload). Five items with progress: logo, photos,
 * menu or prices (files, onto the host card's files), team emails and the first paid date (kept on
 * the card). Bank details are never collected here: they go in the Host app under Payouts (S10.4).
 * An expired link (30 days) shows "This link has expired" and nothing else.
 *
 * #4847 B2: a setup request link (a 12-character code, or any link whose GET answers `version: 2`)
 * renders the pack-driven setup page (src/components/setup/SetupPackPage.tsx), the same page as
 * /s/{code}. Older tokens keep this five-item page.
 */
import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useLocalSearchParams } from "expo-router";

import { color } from "../../src/constants/designSystem";
import { ScrollView } from "../../src/wrappers/SmartScrollView";
import { DateField } from "../../src/components/ui/DateField";
import type { SetupView as PackView } from "../../src/components/setup/SetupPackPage";

// Lazy: /s/{code} shares this page, so a static import would hoist it into the eager __common chunk.
const SetupPackPage = React.lazy(() =>
  import("../../src/components/setup/SetupPackPage").then((mod) => ({ default: mod.SetupPackPage })),
);

type Item = { key: string; label: string; hint: string; kind: "file" | "text" | "date"; accept: "image" | "any" | null; done: boolean; files: number };
type View_ = { brand: string; items: Item[]; done: number; total: number };
type Load = { state: "loading" } | { state: "ready"; view: View_ } | { state: "pack"; view: PackView } | { state: "expired" } | { state: "revoked" } | { state: "invalid" } | { state: "error"; message: string };

const BASE = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "";
const FN = `${BASE}/functions/v1/host-setup-upload`;
const TOKEN = /^(?:[A-Za-z0-9]{12}|[A-Za-z0-9_-]{20,100})$/;
const headers = { apikey: ANON, authorization: `Bearer ${ANON}`, "content-type": "application/json" };

async function post(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(FN, { method: "POST", headers, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

export default function HostSetupRoute(): React.ReactElement {
  const params = useLocalSearchParams<{ token?: string | string[] }>();
  const raw = Array.isArray(params.token) ? params.token[0] ?? "" : params.token ?? "";
  const token = TOKEN.test(raw) ? raw : null;
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ key: string; text: string } | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const picker = useRef<HTMLInputElement | null>(null);
  const pickFor = useRef<Item | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    if (!token) { setLoad({ state: "invalid" }); return; }
    try {
      const res = await fetch(`${FN}?token=${encodeURIComponent(token)}`, { headers });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.status === 410) setLoad({ state: json.code === "revoked" ? "revoked" : "expired" });
      else if (res.status === 404) setLoad({ state: "invalid" });
      else if (!res.ok) setLoad({ state: "error", message: String(json.message ?? "Something went wrong on our side.") });
      else if (json.version === 2) setLoad({ state: "pack", view: json as unknown as PackView });
      else setLoad({ state: "ready", view: json as unknown as View_ });
    } catch {
      setLoad({ state: "error", message: "We couldn’t reach Mingla. Check your connection and try again." });
    }
  }, [token]);
  useEffect(() => { void refresh(); }, [refresh]);

  const upload = async (item: Item, file: File): Promise<void> => {
    setBusy(item.key); setNote(null);
    try {
      const start = await post({ token, action: "file", item: item.key, name: file.name, mime: file.type || "application/octet-stream", size: file.size });
      if (start.status === 410) { setLoad({ state: "expired" }); return; }
      if (start.status !== 200) { setNote({ key: item.key, text: String(start.json.message ?? "That file can’t be added.") }); return; }
      const put = await fetch(String(start.json.upload_url), { method: "PUT", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
      if (!put.ok) { setNote({ key: item.key, text: "The upload stopped. Try again." }); return; }
      const done = await post({ token, action: "file_done", item: item.key, file_id: start.json.file_id });
      if (done.status !== 200) { setNote({ key: item.key, text: String(done.json.message ?? "The upload didn’t finish. Try again.") }); return; }
      setLoad({ state: "ready", view: done.json as unknown as View_ });
      setNote({ key: item.key, text: `${file.name} added.` });
    } catch {
      setNote({ key: item.key, text: "We couldn’t reach Mingla. Check your connection and try again." });
    } finally { setBusy(null); }
  };
  const answer = async (item: Item): Promise<void> => {
    const value = (answers[item.key] ?? "").trim();
    if (!value) { setNote({ key: item.key, text: item.kind === "date" ? "Pick a date first." : "Fill this in first." }); return; }
    setBusy(item.key); setNote(null);
    try {
      const r = await post({ token, action: "answer", item: item.key, value });
      if (r.status === 410) { setLoad({ state: "expired" }); return; }
      if (r.status !== 200) { setNote({ key: item.key, text: String(r.json.message ?? "That wasn’t saved.") }); return; }
      setLoad({ state: "ready", view: r.json as unknown as View_ });
      setNote({ key: item.key, text: "Saved." });
    } catch {
      setNote({ key: item.key, text: "We couldn’t reach Mingla. Check your connection and try again." });
    } finally { setBusy(null); }
  };

  if (load.state === "loading") {
    return <View style={styles.page}><ActivityIndicator color={color.ink} /></View>;
  }
  if (load.state === "pack") {
    return (
      <Suspense fallback={<View style={styles.page}><ActivityIndicator color={color.ink} /></View>}>
        <SetupPackPage code={token} initialView={load.view} />
      </Suspense>
    );
  }
  if (load.state !== "ready") {
    const words = load.state === "expired" ? "This link has expired"
      : load.state === "revoked" ? "This link was replaced by a newer one. Use the newest link we sent you."
      : load.state === "invalid" ? "This link is not valid"
        : load.message;
    return (
      <View style={styles.page}>
        <View style={styles.col}>
          <Text style={styles.logo}>Mingla</Text>
          <Text style={styles.title} accessibilityRole="header" testID="setup-message">{words}</Text>
          {load.state === "error" ? (
            <Pressable accessibilityRole="button" onPress={() => { setLoad({ state: "loading" }); void refresh(); }} style={styles.btn}>
              <Text style={styles.btnText}>Try again</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  }
  return (
    <SetupView view={load.view} busy={busy} note={note} answers={answers} picker={picker}
      onAnswerChange={(key, t) => setAnswers((a) => ({ ...a, [key]: t }))}
      onAnswer={(item) => void answer(item)}
      onPick={(item) => { pickFor.current = item; if (picker.current) { picker.current.accept = item.accept === "image" ? "image/*" : "image/*,application/pdf"; picker.current.click(); } }}
      onFile={(f) => { const item = pickFor.current; if (f && item) void upload(item, f); }} />
  );
}

/** The page body for a live link (named, so it can be rendered on its own). */
export function SetupView({ view: v, busy, note, answers, picker, onAnswerChange, onAnswer, onPick, onFile }: {
  view: View_; busy: string | null; note: { key: string; text: string } | null; answers: Record<string, string>;
  picker?: React.MutableRefObject<HTMLInputElement | null>;
  onAnswerChange: (key: string, text: string) => void; onAnswer: (item: Item) => void; onPick: (item: Item) => void; onFile: (f: File | undefined) => void;
}): React.ReactElement {
  const pct = v.total > 0 ? Math.round((v.done / v.total) * 100) : 0;
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.page}>
      <View style={styles.col}>
        <Text style={styles.logo}>Mingla</Text>
        <Text style={styles.title} accessibilityRole="header">{v.brand}: five things, about ten minutes</Text>
        <Text style={styles.lead}>We build your page within 48 hours of your last upload. You review it before anything goes public.</Text>
        <View style={styles.bar} role="progressbar" aria-valuemin={0} aria-valuemax={v.total} aria-valuenow={v.done} aria-label="Progress">
          <View style={[styles.barFill, { width: `${pct}%` }]} />
        </View>
        <Text style={styles.count} testID="setup-progress"><Text style={styles.strong}>{v.done} of {v.total}</Text> done</Text>
        {v.items.map((item, i) => (
          <View key={item.key} style={styles.row} testID={`setup-item-${item.key}`}>
            <View style={[styles.check, item.done ? styles.checkDone : null]}>
              <Text style={[styles.checkText, item.done ? styles.checkTextDone : null]}>{item.done ? "✓" : String(i + 1)}</Text>
            </View>
            <View style={styles.rowBody}>
              <Text style={styles.strong}>{item.label}</Text>
              <Text style={styles.hint}>{item.hint}{item.files > 1 ? ` · ${item.files} files` : ""}</Text>
              {item.kind !== "file" ? (
                <View style={styles.inline}>
                  {item.kind === "date" ? (
                    // #4847 P7: the date is picked from the Mingla calendar (I-4523-DATES-ARE-PICKED), never typed as YYYY-MM-DD.
                    <View style={styles.dateWrap}>
                      <DateField label="Pick the date" accessibilityLabel={item.label} value={answers[item.key] ?? ""}
                        onChangeValue={(v) => onAnswerChange(item.key, v)} testID={`setup-date-${item.key}`} />
                    </View>
                  ) : (
                    <TextInput
                      accessibilityLabel={item.label}
                      value={answers[item.key] ?? ""}
                      onChangeText={(t) => onAnswerChange(item.key, t)}
                      placeholder="name@yourvenue.com, name@yourvenue.com"
                      style={styles.input}
                    />
                  )}
                  <Pressable accessibilityRole="button" accessibilityLabel={`${item.done ? "Change" : "Save"}: ${item.label}`} disabled={busy === item.key} onPress={() => onAnswer(item)} style={styles.btn}>
                    <Text style={styles.btnText}>{busy === item.key ? "Saving…" : item.done ? "Change" : "Save"}</Text>
                  </Pressable>
                </View>
              ) : null}
              {note?.key === item.key ? <Text style={styles.note} accessibilityLiveRegion="polite">{note.text}</Text> : null}
            </View>
            {item.kind === "file" ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`${item.done ? "Add more" : "Add"}: ${item.label}`} disabled={busy !== null}
                onPress={() => onPick(item)}
                style={styles.btn}>
                <Text style={styles.btnText}>{busy === item.key ? "Adding…" : item.done ? "Add more" : "Add"}</Text>
              </Pressable>
            ) : null}
          </View>
        ))}
        <Text style={styles.bank}>Bank details: add them yourself in the Mingla Host app under Payouts. We never ask for them here.</Text>
        {React.createElement("input", {
          ref: picker, type: "file", hidden: true, "data-testid": "setup-file",
          onChange: (e: { target: HTMLInputElement }) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            onFile(f);
          },
        })}
      </View>
    </ScrollView>
  );
}

const INK = color.ink;
const MUTED = color.text4;      // graphite 700: secondary words on the paper page
const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: color.paper },
  page: { flexGrow: 1, minHeight: "100%", backgroundColor: color.paper, alignItems: "center", justifyContent: "flex-start", paddingHorizontal: 20, paddingVertical: 28 },
  col: { width: "100%", maxWidth: 560, gap: 8 },
  logo: { fontFamily: "Instrument Serif, Georgia, serif", fontSize: 22, fontWeight: "700", color: color.accent },
  title: { fontFamily: "Instrument Serif, Georgia, serif", fontSize: 30, lineHeight: 33, color: INK, marginTop: 6 },
  lead: { fontSize: 14, lineHeight: 21, color: MUTED },
  bar: { height: 10, borderWidth: 1.5, borderColor: INK, borderRadius: 6, overflow: "hidden", marginTop: 6 },
  barFill: { height: "100%", backgroundColor: INK },
  count: { fontSize: 13, color: INK, marginBottom: 4 },
  strong: { fontWeight: "700", color: INK, fontSize: 15 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1.5, borderColor: INK, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12 },
  check: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: INK, alignItems: "center", justifyContent: "center" },
  checkDone: { backgroundColor: INK },
  checkText: { fontWeight: "800", fontSize: 13, color: INK },
  checkTextDone: { color: color.paper },
  rowBody: { flex: 1, minWidth: 0, gap: 2 },
  hint: { fontSize: 13, color: MUTED },
  inline: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6 },
  dateWrap: { flexGrow: 1, minWidth: 200 },
  input: { flexGrow: 1, minWidth: 160, minHeight: 44, borderWidth: 1, borderColor: color.controlOutline, borderRadius: 8, paddingHorizontal: 10, fontSize: 15, color: INK },
  btn: { minHeight: 44, minWidth: 64, borderWidth: 1.5, borderColor: INK, borderRadius: 8, paddingHorizontal: 12, alignItems: "center", justifyContent: "center", backgroundColor: color.paper },
  btnText: { fontWeight: "600", fontSize: 14, color: INK },
  note: { fontSize: 13, color: MUTED, marginTop: 4 },
  bank: { fontSize: 13, lineHeight: 19, color: MUTED, marginTop: 12 },
});
