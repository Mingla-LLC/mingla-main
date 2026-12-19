import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { showAlert } from "../../components/ui/showAlert";
import { Button } from "../../components/ui/Button";
import { GlassCard } from "../../components/ui/GlassCard";
import {
  radius,
  color,
  space,
  type,
  materials,
} from "../../constants/designSystem";
import { CONTACT_IMPORT_ATTESTATION_VERSION } from "../../constants/contactImportAttestation";
import {
  ContactImportError,
  getContactImportStatus,
  type ContactImportFile,
  type ContactImportInspection,
  type ContactImportMapping,
  type ContactImportPreview,
  type ContactImportResult,
  type ContactImportTarget,
} from "../../services/contactImportService";
import { useContactImport } from "../../hooks/useContactImport";
import { randomId } from "../../utils/randomId";
import { pickContactImportFile } from "./contactImportFilePicker";
import { ContactImportOutcomeGrid } from "./ContactImportOutcomeGrid";
import { captureContactImport } from "./contactImportAnalytics";
import { useShareNetworkState } from "../../components/ui/useShareNetworkState";
import { useNavigation } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** #4656 D3 — the app made a bad import request; nothing was changed. */
export const CONTACT_IMPORT_APP_PROBLEM_COPY =
  "We couldn't start that import because of an app problem. Nothing was changed. Confirm again to retry.";
type Step =
  "file" | "columns" | "preview" | "permission" | "importing" | "result";
const targets: ContactImportTarget[] = [
  "ignore",
  "full_name",
  "first_name",
  "last_name",
  "email",
  "phone",
];
const labels: Record<ContactImportTarget, string> = {
  ignore: "Ignore",
  full_name: "Full name",
  first_name: "First name",
  last_name: "Last name",
  email: "Email",
  phone: "Phone",
};
const errorCopy = (e: unknown): string =>
  e instanceof ContactImportError
    ? `${e.message}${e.requestId ? ` Request ID: ${e.requestId}` : ""}`
    : "We couldn't finish the import. Try again.";
// #2465 — the recovery poll is bounded. A server-side import of the maximum
// 10,000 rows completes in about a second (212 rows measured at 0.99 s against
// production), so 60 s of polling is far beyond any honest run time. Past that
// we stop and say so rather than spinning silently.
const POLL_INTERVAL_MS = 3000;
const POLL_MAX_ATTEMPTS = 20;
const hydrateCompletionRows = async (
  brandId: string,
  result: ContactImportResult,
): Promise<ContactImportResult> => {
  const { pageSize, total } = result.resultPage;
  const remainingPages = Array.from(
    { length: Math.max(0, Math.ceil(total / pageSize) - 1) },
    (_, index) => index + 1,
  );
  if (remainingPages.length === 0) return result;
  const remaining = await Promise.all(
    remainingPages.map((page) => getContactImportStatus(brandId, result.batchId, page, pageSize)),
  );
  return {
    ...result,
    resultRows: [...result.resultRows, ...remaining.flatMap((page) => page.resultRows)],
  };
};
export function ContactImportFlow({
  brandId,
  onViewBook,
  viewBookLabel = "View Your Book",
  onReview,
  context = "book",
  onCompleted,
  bottomInsetMode = "screen",
}: {
  brandId: string;
  onViewBook: () => void;
  /** #4962 — opened from the campaign composer: "Back to your campaign". */
  viewBookLabel?: string;
  onReview?: () => void;
  context?: "book" | "manual_group";
  onCompleted?: (result: ContactImportResult) => void;
  /**
   * #4658 — "screen": the flow sits on a full route, so it clears the home bar
   * itself. "sheet": SheetMobile already keeps its own bottom inset under the
   * content, so the flow adds only the fixed gap (no double inset).
   */
  bottomInsetMode?: "screen" | "sheet";
}): React.ReactElement {
  const api = useContactImport();
  const insets = useSafeAreaInsets();
  const bottomClearance =
    (bottomInsetMode === "sheet" ? 0 : insets.bottom) + space[4];
  const navigation = useNavigation();
  const sanctionedExitRef = useRef(false);
  const [step, setStep] = useState<Step>("file"),
    [file, setFile] = useState<ContactImportFile | null>(null),
    [inspection, setInspection] = useState<ContactImportInspection | null>(
      null,
    ),
    [mapping, setMapping] = useState<ContactImportMapping>({}),
    [preview, setPreview] = useState<ContactImportPreview | null>(null),
    [result, setResult] = useState<ContactImportResult | null>(null),
    [idempotencyKey, setIdempotencyKey] = useState<string | null>(null),
    [accepted, setAccepted] = useState(false),
    [error, setError] = useState<string | null>(null),
    // #2465 — the status poll is armed ONLY after an execute attempt has
    // resolved without a terminal answer. Arming it off `step === "importing"`
    // alone raced a duplicate status request against the execute itself (two
    // preflights 1 ms apart in production) and, worse, kept running forever on
    // a batch that never left `previewed`.
    [pollArmed, setPollArmed] = useState(false),
    [, setClock] = useState(0);
  const online = useShareNetworkState();
  useEffect(() => captureContactImport("contact_import_opened"), []);
  useEffect(() => {
    setAccepted(false);
    setFile(null);
    setInspection(null);
    setMapping({});
    setPreview(null);
    setResult(null);
    setIdempotencyKey(null);
    setError(null);
    setStep("file");
    sanctionedExitRef.current = false;
  }, [brandId]);
  useEffect(() => {
    if (!preview) return;
    const delay = Math.max(0, Date.parse(preview.expiresAt) - Date.now());
    const timer = setTimeout(() => setClock((value) => value + 1), delay + 25);
    return () => clearTimeout(timer);
  }, [preview]);
  useEffect(() => {
    if (step !== "importing" || !pollArmed || !preview || !online) return;
    let stopped = false;
    let attempts = 0;
    // #2465 — the poll MUST terminate. Previously only `completed` and
    // `failed` ended it, so a batch stuck at `previewed` (execute never
    // reached the server) span forever with no error and no way out.
    const giveUp = (message: string) => {
      if (stopped) return;
      setPollArmed(false);
      setStep("permission");
      setError(message);
      captureContactImport("execute_unconfirmed", { pollAttempts: attempts });
    };
    const poll = async () => {
      attempts += 1;
      try {
        const recovered = await getContactImportStatus(
          brandId,
          preview.batchId,
        );
        if (stopped) return;
        if (recovered.state === "completed") {
          setPollArmed(false);
          setResult(recovered);
          setStep("result");
          setError(null);
          onCompleted?.(context === "manual_group" ? await hydrateCompletionRows(brandId, recovered) : recovered);
          return;
        }
        if (recovered.state === "failed") {
          giveUp("That import didn't finish. Nothing was changed — confirm again to retry.");
          return;
        }
        // `previewed` means the server never started this import, so the
        // confirm request never landed. That is terminal, not in-progress:
        // waiting longer can never change it. Retrying is safe — the batch
        // and its preview token are still valid.
        if (recovered.state === "previewed") {
          giveUp("We couldn't start that import. Nothing was changed — confirm again to retry.");
          return;
        }
        if (attempts >= POLL_MAX_ATTEMPTS) {
          giveUp("We couldn't confirm this import. Open Your Book to check before retrying.");
        }
      } catch {
        if (stopped) return;
        if (attempts >= POLL_MAX_ATTEMPTS) {
          giveUp("We couldn't reach Mingla to confirm this import. Check Your Book before retrying.");
          return;
        }
        setError("Checking import status…");
      }
    };
    void poll();
    const timer = setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [brandId, context, online, onCompleted, pollArmed, preview, step]);
  useEffect(() => {
    if (Platform.OS !== "web" || step !== "importing") return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "Your import is still running.";
    };
    globalThis.addEventListener?.("beforeunload", guard);
    return () => globalThis.removeEventListener?.("beforeunload", guard);
  }, [step]);
  useEffect(() => {
    if (Platform.OS === "web" || step !== "importing") return;
    const unsubscribe = navigation.addListener(
      "beforeRemove" as never,
      (raw: unknown) => {
        if (sanctionedExitRef.current) {
          sanctionedExitRef.current = false;
          return;
        }
        const event = raw as {
          preventDefault: () => void;
          data: { action: unknown };
        };
        event.preventDefault();
        showAlert(
          "Your import is still running",
          "You can leave and check its status later.",
          [
            { text: "Keep waiting", style: "cancel" },
            {
              text: "Leave",
              onPress: () => {
                sanctionedExitRef.current = true;
                navigation.dispatch(event.data.action as never);
              },
            },
          ],
        );
      },
    );
    return unsubscribe;
  }, [navigation, step]);
  const mappingValid = useMemo(() => {
    const v = Object.values(mapping).filter((x) => x !== "ignore");
    return (
      (v.includes("email") || v.includes("phone")) &&
      new Set(v).size === v.length &&
      !(
        v.includes("full_name") &&
        (v.includes("first_name") || v.includes("last_name"))
      )
    );
  }, [mapping]);
  const previewExpired = preview
    ? Date.parse(preview.expiresAt) <= Date.now()
    : false;
  const choose = async () => {
    try {
      const selected = await pickContactImportFile();
      if (!selected) return;
      setFile(selected);
      setInspection(null);
      setPreview(null);
      setAccepted(false);
      setIdempotencyKey(null);
      setError(null);
      captureContactImport("file_selected", {
        size_bucket: selected.size > 1_000_000 ? "large" : "small",
      });
    } catch (e) {
      setError(errorCopy(e));
    }
  };
  const inspect = async () => {
    if (!file) return;
    setError(null);
    try {
      const x = await api.inspect.mutateAsync({ brandId, file });
      setInspection(x);
      setMapping(x.suggestedMapping);
      setStep("columns");
      captureContactImport("mapping_viewed", {
        provider: x.file.detectedProvider,
        row_count: x.file.rowCount,
      });
    } catch (e) {
      if (
        e instanceof ContactImportError &&
        ["PREVIEW_STALE_OR_TAMPERED", "INSPECTION_STALE_OR_TAMPERED"].includes(
          e.code,
        )
      ) {
        setAccepted(false);
        setError(
          "This preview is out of date. Check the file again before importing.",
        );
      } else setError(errorCopy(e));
    }
  };
  const makePreview = async () => {
    if (!file || !inspection || !mappingValid) return;
    setError(null);
    try {
      const p = await api.preview.mutateAsync({
        brandId,
        file,
        inspection,
        mapping,
      });
      setPreview(p);
      setAccepted(false);
      setStep("preview");
      captureContactImport("preview_succeeded", {
        row_count: p.counts.rowCount,
        provider: p.file.detectedProvider,
      });
    } catch (e) {
      setError(errorCopy(e));
      captureContactImport("preview_failed", {
        code: e instanceof ContactImportError ? e.code : "unknown",
      });
    }
  };
  const execute = async () => {
    if (!preview || !accepted) return;
    setStep("importing");
    // #2465 — keep the poll disarmed while the execute request is in flight so
    // it cannot fire a second, racing status request against it.
    setPollArmed(false);
    setError(null);
    captureContactImport("execute_started");
    let key: string;
    try {
      key = idempotencyKey ?? randomId();
    } catch {
      // #4656 D1 — no secure random source (secure_random_unavailable): say so
      // instead of sending an id the server would reject.
      setError(CONTACT_IMPORT_APP_PROBLEM_COPY);
      setStep("permission");
      return;
    }
    setIdempotencyKey(key);
    try {
      const r = await api.execute.mutateAsync({
        brandId,
        preview,
        mapping,
        idempotencyKey: key,
      });
      setResult(r);
      setStep("result");
      onCompleted?.(context === "manual_group" ? await hydrateCompletionRows(brandId, r) : r);
      captureContactImport("execute_completed", {
        row_count: r.counts.rowCount,
        context,
      });
      captureContactImport("result_viewed");
    } catch (e) {
      if (e instanceof ContactImportError && e.code === "FORBIDDEN") {
        setError("Your access changed. Ask a brand owner for permission.");
        setAccepted(false);
        setStep("permission");
      } else if (e instanceof ContactImportError && e.code === "INVALID_IDEMPOTENCY_KEY") {
        // #4656 D3 — the server refused the app's key before touching the batch;
        // drop it so the retry mints a fresh one.
        setIdempotencyKey(null);
        setError(CONTACT_IMPORT_APP_PROBLEM_COPY);
        setStep("permission");
      } else {
        setError("Checking import status…");
        try {
          const recovered = await getContactImportStatus(
            brandId,
            preview.batchId,
          );
          if (recovered.state === "completed") {
            setResult(recovered);
            setStep("result");
            setError(null);
            onCompleted?.(context === "manual_group" ? await hydrateCompletionRows(brandId, recovered) : recovered);
          } else if (recovered.state === "failed") {
            setError("That import didn't finish. Nothing was changed — confirm again to retry.");
            setStep("permission");
          } else if (recovered.state === "previewed") {
            // #2465 — the confirm request never reached the server. Say so and
            // let her retry, instead of parking on a spinner that can never end.
            setError("We couldn't start that import. Nothing was changed — confirm again to retry.");
            setStep("permission");
          } else {
            // Genuinely mid-flight (`executing`) — now, and only now, watch it.
            setPollArmed(true);
            setStep("importing");
          }
        } catch {
          setError("We couldn't confirm the result yet. Try again.");
          setStep("permission");
        }
      }
      captureContactImport("execute_failed", {
        code: e instanceof ContactImportError ? e.code : "unknown",
      });
    }
  };
  const reset = () => {
    setStep("file");
    setFile(null);
    setInspection(null);
    setPreview(null);
    setResult(null);
    setAccepted(false);
    setIdempotencyKey(null);
    setPollArmed(false);
    setError(null);
  };
  const loadMoreResults = async () => {
    if (!result || result.resultRows.length >= result.resultPage.total) return;
    try {
      const next = await getContactImportStatus(
        brandId,
        result.batchId,
        result.resultPage.page + 1,
        result.resultPage.pageSize,
      );
      setResult({
        ...next,
        resultRows: [...result.resultRows, ...next.resultRows].filter(
          (row, index, all) =>
            all.findIndex(
              (candidate) => candidate.rowNumber === row.rowNumber,
            ) === index,
        ),
      });
    } catch (e) {
      setError(errorCopy(e));
    }
  };
  if (step === "columns" && inspection)
    return (
      <View style={s.host}>
        <FlatList
          data={inspection.file.headers}
          contentContainerStyle={{ paddingBottom: bottomClearance }}
          ListHeaderComponent={
            <View style={s.columnsHeader}>
              <Text accessibilityRole="header" style={s.h2}>
                Map columns
              </Text>
              <Text style={s.body}>
                {inspection.file.detectedProvider === "generic"
                  ? "Choose what each column means."
                  : `${inspection.file.detectedProvider === "eventbrite" ? "Eventbrite" : "Mailchimp"} columns detected`}
              </Text>
            </View>
          }
          keyExtractor={(h) => h}
          initialNumToRender={14}
          renderItem={({ item, index }) => (
            <View style={s.mapRow}>
              <View style={s.grow}>
                <Text style={s.mapHeader}>{item}</Text>
                <Text style={s.sample}>
                  {inspection.samples[index]?.values
                    .filter(Boolean)
                    .join(" · ") || "No sample"}
                </Text>
              </View>
              <View style={s.targetWrap}>
                {targets.map((t) => (
                  <Pressable
                    key={t}
                    accessibilityRole="button"
                    accessibilityLabel={`${item} maps to ${labels[t]}`}
                    onPress={() => setMapping((m) => ({ ...m, [item]: t }))}
                    style={[s.choice, mapping[item] === t && s.choiceActive]}
                  >
                    <Text
                      style={[
                        s.choiceText,
                        mapping[item] === t && s.choiceActiveText,
                      ]}
                    >
                      {labels[t]}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          )}
          ListFooterComponent={
            <View style={s.footer}>
              {!mappingValid && (
                <Text accessibilityLiveRegion="polite" style={s.err}>
                  Choose an email or phone column. Use each field once, and use
                  Full name or First/Last—not both.
                </Text>
              )}
              <Button
                label="Continue"
                size="lg"
                fullWidth
                disabled={!mappingValid || api.preview.isPending}
                loading={api.preview.isPending}
                onPress={makePreview}
              />
              {error && <Text style={s.err}>{error}</Text>}
            </View>
          }
        />
      </View>
    );
  if ((step === "preview" || step === "permission") && preview)
    return (
      <FlatList
        style={s.host}
        contentContainerStyle={{ paddingBottom: bottomClearance }}
        data={preview.rows}
        keyExtractor={(r) => String(r.rowNumber)}
        ListHeaderComponent={
          <View style={s.section}>
            <Text accessibilityRole="header" style={s.h2}>
              Preview
            </Text>
            <Text style={s.body}>Nothing is added until you confirm.</Text>
            <Text style={s.sample}>
              Showing all {preview.rows.length} preview rows.
            </Text>
            <ContactImportOutcomeGrid counts={preview.counts} />
            <GlassCard variant="elevated" style={s.attestation}>
              <Text style={s.eyebrow}>PERMISSION TO CONTACT</Text>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: accepted }}
                accessibilityLabel={preview.attestation.text}
                onPress={() => {
                  setAccepted((v) => !v);
                  captureContactImport("attestation_checked");
                }}
                style={s.checkRow}
              >
                <View style={[s.box, accepted && s.boxOn]}>
                  {accepted && <Text style={s.check}>✓</Text>}
                </View>
                <Text style={s.legal}>{preview.attestation.text}</Text>
              </Pressable>
            </GlassCard>
          </View>
        }
        renderItem={({ item }) => (
          <View style={s.row}>
            <Text style={s.body}>
              Row {item.rowNumber} · {item.outcome}
            </Text>
            <Text style={s.sample}>
              {item.reasonCode ??
                [
                  item.emailSuppressed && "Email suppressed",
                  item.smsSuppressed && "Text suppressed",
                ]
                  .filter(Boolean)
                  .join(" · ")}
            </Text>
          </View>
        )}
        ListFooterComponent={
          <View style={s.footer}>
            <Button
              label={`Confirm and import ${preview.counts.rowCount} contacts`}
              size="lg"
              fullWidth
              accentColor={color.accent}
              disabled={
                !online ||
                previewExpired ||
                !accepted ||
                preview.attestation.version !==
                  CONTACT_IMPORT_ATTESTATION_VERSION
              }
              onPress={execute}
            />
            {!online && (
              <Text style={s.err}>You’re offline. Reconnect to continue.</Text>
            )}
            {previewExpired && (
              <Text style={s.err}>
                This preview is out of date. Check the file again before
                importing.
              </Text>
            )}
            {error && <Text style={s.err}>{error}</Text>}
          </View>
        }
      />
    );
  if (step === "importing")
    return (
      <View style={[s.center, { paddingBottom: bottomClearance }]}>
        <Text accessibilityRole="header" style={s.h2}>
          Importing…
        </Text>
        <Text style={s.body}>You can leave and check its status later.</Text>
        <Text style={s.sample}>Your import is still running.</Text>
        {/* #2465 — never spin silently. If the poll is reporting trouble, the
            person watching this screen must be able to read it. */}
        {error ? (
          <Text accessibilityLiveRegion="polite" style={s.body}>
            {error}
          </Text>
        ) : null}
        <Button label="Importing…" loading disabled onPress={() => undefined} />
      </View>
    );
  if (step === "result" && result)
    return (
      <FlatList
        style={s.host}
        contentContainerStyle={{ paddingBottom: bottomClearance }}
        data={result.resultRows}
        keyExtractor={(row) => String(row.rowNumber)}
        renderItem={({ item }) => (
          <View style={s.row}>
            <Text style={s.body}>
              Row {item.rowNumber} · {item.outcome}
            </Text>
            {!!item.reasonCode && (
              <Text style={s.sample}>{item.reasonCode}</Text>
            )}
          </View>
        )}
        ListHeaderComponent={
          <View style={s.section}>
            <Text accessibilityRole="header" style={s.h2}>
              Import complete
            </Text>
            <ContactImportOutcomeGrid counts={result.counts} />
            <Text style={s.sample}>
              Showing {result.resultRows.length} of {result.resultPage.total}{" "}
              result rows.
            </Text>
            {result.counts.reviewCount > 0 &&
              (onReview ? (
                <Button
                  label="Review conflicts"
                  variant="ghost"
                  onPress={onReview}
                />
              ) : (
                <Text style={s.body}>Conflict review is coming next</Text>
              ))}
            <Button
              label="Import another CSV"
              variant="ghost"
              onPress={reset}
            />
            {result.resultRows.length < result.resultPage.total && (
              <Button
                label="Load more"
                variant="ghost"
                onPress={loadMoreResults}
              />
            )}
            {error && <Text style={s.err}>{error}</Text>}
            <Button
              label={viewBookLabel}
              size="lg"
              fullWidth
              onPress={onViewBook}
            />
          </View>
        }
      />
    );
  return (
    <ScrollView
      contentContainerStyle={[s.section, { paddingBottom: bottomClearance }]}
      keyboardShouldPersistTaps="handled"
    >
      <Text accessibilityRole="header" style={s.h2}>
        {context === "manual_group" ? "Upload contacts" : "Import contacts"}
      </Text>
      <Text style={s.body}>
        {context === "manual_group"
          ? "Everyone uploaded is saved to Your Book first."
          : "Upload a CSV with a name, email, or phone column."}
      </Text>
      <GlassCard variant="base" style={s.fileCard}>
        <Text style={s.h3}>{file?.name ?? "Choose CSV"}</Text>
        <Text style={s.sample}>
          {file ? `${Math.ceil(file.size / 1024)} KB` : "Up to 10,000 rows."}
        </Text>
        <Button
          label={file ? "Change file" : "Choose CSV"}
          variant="ghost"
          onPress={choose}
        />
        {error && (
          <Text accessibilityLiveRegion="assertive" style={s.err}>
            {error}
          </Text>
        )}
      </GlassCard>
      {file && (
        <Button
          label="Continue"
          size="lg"
          fullWidth
          loading={api.inspect.isPending}
          disabled={api.inspect.isPending}
          onPress={inspect}
        />
      )}
      {api.inspect.isPending && (
        <Text style={s.body}>Reading your columns…</Text>
      )}
    </ScrollView>
  );
}
const s = StyleSheet.create({
  host: { flex: 1, backgroundColor: color.canvas },
  section: {
    padding: space[4],
    gap: space[4],
    maxWidth: 960,
    width: "100%",
    alignSelf: "center",
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
    backgroundColor: color.canvas,
    padding: space[6],
  },
  h2: { ...type.title, color: color.text1 },
  h3: { ...type.h1, color: color.text1 },
  body: { ...type.body, color: color.text2 },
  eyebrow: { ...type.label, color: color.text3 },
  fileCard: {
    minHeight: 176,
    padding: space[6],
    alignItems: "center",
    justifyContent: "center",
    gap: space[2],
    overflow: "hidden",
    ...(Platform.OS === "android"
      ? {
          backgroundColor: materials.pane.solidFill,
          borderColor: color.card2,
          elevation: 0,
        }
      : null),
  },
  columnsHeader: {
    paddingHorizontal: space[4],
    paddingTop: space[4],
    gap: space[2],
  },
  mapRow: {
    padding: space[4],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
    gap: space[2],
  },
  grow: { flex: 1 },
  mapHeader: { ...type.body, color: color.text1, fontWeight: "600" },
  sample: { ...type.small, color: color.text3 },
  targetWrap: { flexDirection: "row", flexWrap: "wrap", gap: space[1] },
  choice: {
    minHeight: 44,
    paddingHorizontal: space[2],
    justifyContent: "center",
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.line,
  },
  choiceActive: { backgroundColor: color.accentLine, borderColor: color.accentLine },
  choiceText: { ...type.small, color: color.text2 },
  choiceActiveText: { color: color.text1, fontWeight: "600" },
  footer: { padding: space[4], gap: space[2] },
  err: { ...type.small, color: color.danger },
  attestation: { padding: space[4], gap: space[2] },
  checkRow: {
    minHeight: 44,
    flexDirection: "row",
    gap: space[2],
    alignItems: "flex-start",
  },
  box: {
    width: 24,
    height: 24,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: color.line,
    alignItems: "center",
    justifyContent: "center",
  },
  boxOn: { backgroundColor: color.accent, borderColor: color.accent },
  check: { color: color.canvas, fontWeight: "700" },
  legal: { ...type.body, color: color.text1, flex: 1 },
  row: {
    padding: space[4],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
});
