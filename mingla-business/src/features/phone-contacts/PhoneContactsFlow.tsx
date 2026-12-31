/**
 * #4764 — pre-permission -> OS prompt -> picker -> consent (v2) -> batched
 * import -> (creator/event, text now) confirm sheet -> send.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { sheetFitHeight } from "../../components/ui/sheetFitHeight";
import { MeasuredSheetLayout } from "../../components/ui/MeasuredSheetLayout";
import { useShareNetworkState } from "../../components/ui/useShareNetworkState";
import { radius, space } from "../../constants/designSystem";
import { useHostTheme } from "../../hooks/useHostTheme";
import {
  defaultPhoneImportDeps,
  PhoneContactsImportError,
  preparePhoneContactsImport,
  runPhoneContactsImport,
  type PhoneImportSession,
} from "../../services/phoneContactsImportService";
import { randomUuid } from "../../utils/randomId";
import { TextInvitesConfirmSheet, type TextInvitesPerson } from "../invites/textEveryone/TextInvitesConfirmSheet";
import { writePhoneContactsCsvFile } from "./phoneContactsCsvFile";
import {
  ALLOW_CONTACTS,
  CANCEL,
  CONSENT_CONFIRM,
  consentFallback,
  DENIED_BODY,
  DENIED_TITLE,
  IMPORT_A_FILE,
  IMPORT_FAILED,
  importProgressLabel,
  NOT_NOW,
  OPEN_SETTINGS,
  PRE_PERMISSION_BODY,
  PRE_PERMISSION_TITLE,
  TRY_AGAIN,
} from "./phoneContactsCopy";
import { PhoneContactsPicker } from "./PhoneContactsPicker";
import {
  chooseMorePhoneContacts,
  getPhoneContactsPermission,
  readPhoneContacts,
  requestPhoneContactsPermission,
} from "./phoneContactsSource";
import type { PhoneContact } from "./phoneContactsTypes";

export type PhoneContactsFlowProps = {
  visible: boolean;
  brandId: string;
  brandName: string;
  mode: "book" | "creator" | "event";
  event?: { id: string; name: string; dateLabel: string; isDraft: boolean } | null;
  onClose: () => void;
  onAdded: (result: { brandPersonIds: string[]; withPhone: string[]; skipped: number }) => void;
  onSent?: (result: { clientRequestId: string; textCount: number; otherCount: number }) => void;
  /** optional: "Import a file" on the denied sheet (E passes the file import opener). */
  onImportFile?: () => void;
  /** optional: "Add person" on the empty picker. */
  onAddPerson?: () => void;
};

type Step = "checking" | "intro" | "denied" | "loading" | "picker" | "consent" | "importing" | "failed" | "confirm";

export function PhoneContactsFlow(props: PhoneContactsFlowProps): React.ReactElement | null {
  const t = useHostTheme();
  const online = useShareNetworkState();
  const insets = useSafeAreaInsets();
  // Height the current small step needs; null until it is measured.
  const [natural, setNatural] = useState<number | null>(null);
  const [step, setStep] = useState<Step>("checking");
  const [limited, setLimited] = useState(false);
  const [contacts, setContacts] = useState<PhoneContact[]>([]);
  const [picked, setPicked] = useState<PhoneContact[]>([]);
  const [textNow, setTextNow] = useState(false);
  const [consentTicked, setConsentTicked] = useState(false);
  const [consentText, setConsentText] = useState<string>("");
  const [progress, setProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [people, setPeople] = useState<TextInvitesPerson[]>([]);
  const [busy, setBusy] = useState(false);
  const session = useRef<PhoneImportSession | null>(null);
  const deps = useRef(defaultPhoneImportDeps(writePhoneContactsCsvFile, randomUuid)).current;

  const load = useCallback(async (isLimited: boolean) => {
    setLimited(isLimited);
    setStep("loading");
    try {
      setContacts(await readPhoneContacts());
    } catch {
      setContacts([]);
    }
    setStep("picker");
  }, []);

  useEffect(() => {
    if (!props.visible) return;
    let live = true;
    setStep("checking");
    void getPhoneContactsPermission().then((p) => {
      if (!live) return;
      if (p === "granted" || p === "limited") void load(p === "limited");
      else setStep(p === "denied" ? "denied" : "intro");
    });
    return () => {
      live = false;
    };
  }, [props.visible, load]);

  const allow = async (): Promise<void> => {
    const p = await requestPhoneContactsPermission();
    if (p === "granted" || p === "limited") await load(p === "limited");
    else setStep("denied");
  };

  const submit = async (list: PhoneContact[], now: boolean): Promise<void> => {
    setPicked(list);
    setTextNow(now);
    setConsentTicked(false);
    setStep("consent");
    setBusy(true);
    try {
      session.current = await preparePhoneContactsImport(props.brandId, list, deps);
      setConsentText(session.current.consent?.text ?? consentFallback(props.brandName));
    } catch {
      session.current = null;
      setConsentText(consentFallback(props.brandName));
      setStep("failed");
    } finally {
      setBusy(false);
    }
  };

  const runImport = async (): Promise<void> => {
    if (!session.current) {
      await submit(picked, textNow);
      return;
    }
    setStep("importing");
    try {
      const done = await runPhoneContactsImport(session.current, deps, (d, total) => setProgress({ done: d, total }));
      const ids = done.people.map((p) => p.brandPersonId);
      props.onAdded({
        brandPersonIds: ids,
        withPhone: done.people.filter((p) => p.hasPhone).map((p) => p.brandPersonId),
        skipped: done.skipped,
      });
      const next: TextInvitesPerson[] = done.people.map((p) => {
        const c = picked[p.sourceIndex];
        return { brandPersonId: p.brandPersonId, name: c?.name ?? "", hasPhone: p.hasPhone, hasEmail: p.hasEmail, hasAccount: false, phone: c?.phones[0] };
      });
      setPeople(next);
      if (textNow && props.event && props.mode !== "book" && next.length > 0) setStep("confirm");
      else props.onClose();
    } catch (e) {
      if (!(e instanceof PhoneContactsImportError)) session.current = null;
      setStep("failed");
    }
  };

  if (!props.visible) return null;

  const textStyle = { color: t.text1 };
  // #4764: sized to its content, and it scrolls when that is too tall. A plain
  // Sheet and not FitSheet, so picker -> consent resizes the one open sheet
  // instead of closing it and opening another.
  const smallSheet = (children: React.ReactNode, testID: string, buttons: React.ReactNode = null): React.ReactElement => (
    <Sheet visible onClose={props.onClose} snapPoint={sheetFitHeight(natural, insets.bottom)} testID={testID}>
      <MeasuredSheetLayout
        key={testID}
        onNaturalHeight={setNatural}
        contentStyle={s.sheet}
        footer={buttons === null ? null : <View style={s.foot}>{buttons}</View>}
        testID={`${testID}-fit`}
      >
        {children}
      </MeasuredSheetLayout>
    </Sheet>
  );

  switch (step) {
    case "checking":
    case "loading":
      return null;
    case "intro":
      return smallSheet(
        <>
          <Text style={[s.title, textStyle]}>{PRE_PERMISSION_TITLE}</Text>
          <Text style={[s.body, { color: t.text2 }]}>{PRE_PERMISSION_BODY}</Text>
        </>,
        "phone-contacts-intro",
        <>
          <Button label={ALLOW_CONTACTS} onPress={allow} fullWidth testID="phone-contacts-allow" />
          <Button label={NOT_NOW} variant="ghost" onPress={props.onClose} fullWidth testID="phone-contacts-not-now" />
        </>,
      );
    case "denied":
      return smallSheet(
        <>
          <Text style={[s.title, textStyle]}>{DENIED_TITLE}</Text>
          <Text style={[s.body, { color: t.text2 }]}>{DENIED_BODY}</Text>
        </>,
        "phone-contacts-denied",
        <>
          <Button label={OPEN_SETTINGS} onPress={() => void Linking.openSettings()} fullWidth testID="phone-contacts-open-settings" />
          {props.onImportFile ? (
            <Button
              label={IMPORT_A_FILE}
              variant="secondary"
              onPress={() => {
                props.onClose();
                props.onImportFile?.();
              }}
              fullWidth
              testID="phone-contacts-import-file"
            />
          ) : null}
        </>,
      );
    case "picker":
      return (
        <Sheet visible onClose={props.onClose} snapPoint="full" testID="phone-contacts-picker-sheet">
          <PhoneContactsPicker
            contacts={contacts}
            mode={props.mode}
            hasEvent={!!props.event}
            limited={limited}
            online={online}
            onCancel={props.onClose}
            onChooseMore={() => void chooseMorePhoneContacts().then(async (ok) => { if (ok) await load(true); })}
            onSubmit={(list, now) => void submit(list, now)}
            onAddPerson={props.onAddPerson}
          />
        </Sheet>
      );
    case "consent":
      return smallSheet(
          <Pressable
            onPress={() => setConsentTicked((v) => !v)}
            accessibilityRole="checkbox"
            accessibilityLabel={consentText}
            accessibilityState={{ checked: consentTicked }}
            aria-checked={consentTicked}
            style={[s.consent, { borderColor: consentTicked ? t.text1 : t.line }]}
            testID="phone-contacts-consent"
          >
            <View
              style={[s.tick, { borderColor: consentTicked ? t.text1 : t.text2, backgroundColor: consentTicked ? t.text1 : "transparent" }]}
              testID="phone-contacts-consent-tick"
            >
              {consentTicked ? <Text style={[s.tickMark, { color: t.canvas }]} maxFontSizeMultiplier={1}>✓</Text> : null}
            </View>
            <Text style={[s.body, s.consentText, textStyle]}>{consentText}</Text>
          </Pressable>,
        "phone-contacts-consent-sheet",
        <>
          <Button label={CONSENT_CONFIRM} onPress={runImport} disabled={!consentTicked || busy || !online} loading={busy} fullWidth testID="phone-contacts-consent-confirm" />
          <Button label={CANCEL} variant="ghost" onPress={props.onClose} fullWidth />
        </>,
      );
    case "importing":
    case "failed": {
      const pct = progress.total > 0 ? progress.done / progress.total : 0;
      return smallSheet(
        <>
          <Text style={[s.title, textStyle]}>{step === "failed" ? IMPORT_FAILED : importProgressLabel(progress.done, progress.total)}</Text>
          <View style={[s.track, { backgroundColor: t.line }]} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: progress.total, now: progress.done }}>
            <View style={[s.fill, { width: `${Math.round(pct * 100)}%`, backgroundColor: t.text1 }]} />
          </View>
        </>,
        "phone-contacts-importing",
        step === "failed" ? <Button label={TRY_AGAIN} onPress={runImport} disabled={!online} fullWidth testID="phone-contacts-try-again" /> : null,
      );
    }
    case "confirm":
      return props.event ? (
        <TextInvitesConfirmSheet
          visible
          brandId={props.brandId}
          brandName={props.brandName}
          event={props.event}
          people={people}
          onClose={props.onClose}
          onSent={(r) => {
            props.onSent?.(r);
            props.onClose();
          }}
        />
      ) : null;
    default:
      return null;
  }
}

const s = StyleSheet.create({
  sheet: { paddingHorizontal: space[5], paddingTop: space[5], paddingBottom: space[3], gap: space[3] },
  foot: { paddingHorizontal: space[5], gap: space[3] },
  title: { fontSize: 20, fontWeight: "600" },
  body: { fontSize: 15, lineHeight: 21 },
  consent: { flexDirection: "row", alignItems: "flex-start", gap: space[3], borderWidth: 1, borderRadius: radius.md, padding: space[3] },
  consentText: { flex: 1, minWidth: 0 },
  tick: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  tickMark: { fontSize: 14, lineHeight: 18, fontWeight: "700" },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  fill: { height: 6, borderRadius: 3 },
});

export default PhoneContactsFlow;
