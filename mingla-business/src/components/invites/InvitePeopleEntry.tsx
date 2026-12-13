/**
 * #4764 — "Invite people" entry points shared by the guest list and Blasts.
 *
 * Loaded lazily (LazyInvitePeopleEntry): nothing here is in the boot bundle.
 *
 *   InvitePeopleMenuSheet   "Invite people" / "They're invited to {event} and
 *                           show on its guest list." with "Add from my
 *                           contacts" (phone) or "Import a file" (web),
 *                           "Choose from Your Book" (dimmed when empty), Cancel.
 *   ContactImportSheet      the existing ContactImportFlow in a sheet.
 *   InvitePeopleController  the menu, the phone-contacts flow (mode "event"),
 *                           the Book picker and the text-invites confirm sheet,
 *                           ending in onSent.
 */
import { useInfiniteQuery } from "@tanstack/react-query";
import React, { useMemo, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, space, type } from "../../constants/designSystem";
import { LazyPhoneContactsFlow } from "../../features/phone-contacts/LazyPhoneContactsFlow";
import { LazyTextInvitesConfirmSheet } from "../../features/invites/textEveryone/LazyTextInvitesConfirmSheet";
import type { TextInvitesPerson } from "../../features/invites/textEveryone/TextInvitesConfirmSheet";
import { listWizardInviteBookPeople } from "../../services/offeringInvitePlanService";
import type { BrandPersonSummary } from "../../types/people";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { loadInvitePeopleStep } from "./LazyInvitePeopleStep";

// The Book picker lives in the invite chunk; it loads through that chunk's one owner.
const BookPeoplePickerSheet = React.lazy(() =>
  loadInvitePeopleStep().then((m) => ({ default: m.BookPeoplePickerSheet })),
);

export {
  ADD_FROM_MY_CONTACTS, CHOOSE_FROM_YOUR_BOOK, ContactImportSheet, IMPORT_A_FILE, INVITE_MENU_TITLE,
  useCanUsePhoneContacts, inviteMenuBody, type InviteEvent, type InviteSent,
} from "./ContactImportSheet";
import {
  ADD_FROM_MY_CONTACTS, CHOOSE_FROM_YOUR_BOOK, ContactImportSheet, IMPORT_A_FILE, INVITE_MENU_TITLE,
  useCanUsePhoneContacts, inviteMenuBody, type InviteEvent, type InviteSent,
} from "./ContactImportSheet";

export function personToInvitee(person: BrandPersonSummary): TextInvitesPerson {
  const phone = person.contacts.find((c) => c.channel === "phone");
  return {
    brandPersonId: person.personId,
    name: person.displayName,
    hasPhone: phone !== undefined,
    hasEmail: person.contacts.some((c) => c.channel === "email"),
    hasAccount: false,
    ...(phone !== undefined ? { phone: phone.value } : {}),
  };
}

export function InvitePeopleMenuSheet(props: {
  visible: boolean;
  eventName: string;
  bookEmpty: boolean;
  onClose: () => void;
  onContacts: () => void;
  onImportFile: () => void;
  onChooseBook: () => void;
}): React.ReactElement {
  const phone = useCanUsePhoneContacts();
  return (
    <Sheet visible={props.visible} onClose={props.onClose} snapPoint="half" testID="invite-people-menu">
      <View style={styles.menu}>
        <Text accessibilityRole="header" style={styles.title}>{INVITE_MENU_TITLE}</Text>
        <Text style={styles.body}>{inviteMenuBody(props.eventName)}</Text>
        {phone ? (
          <MenuRow testID="invite-menu-contacts" label={ADD_FROM_MY_CONTACTS} onPress={props.onContacts} />
        ) : Platform.OS === "web" ? (
          <MenuRow testID="invite-menu-import" label={IMPORT_A_FILE} onPress={props.onImportFile} />
        ) : null}
        <MenuRow testID="invite-menu-book" label={CHOOSE_FROM_YOUR_BOOK} disabled={props.bookEmpty}
          onPress={props.onChooseBook} />
        <Button label="Cancel" variant="ghost" fullWidth onPress={props.onClose} testID="invite-menu-cancel" />
      </View>
    </Sheet>
  );
}

function MenuRow(props: { label: string; onPress: () => void; disabled?: boolean; testID: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled === true} onPress={props.onPress} testID={props.testID}
      style={({ pressed }) => [styles.row, props.disabled === true && styles.rowDisabled, pressed && styles.rowPressed]}>
      <Text style={styles.rowText}>{props.label}</Text>
      <Text style={styles.chevron} accessibilityElementsHidden>›</Text>
    </Pressable>
  );
}

type Step = "menu" | "contacts" | "import" | "book" | "confirm" | null;

/**
 * Guest list + Blasts: menu → phone contacts (mode "event", which sends on its
 * own and calls onSent) or Book picker / file import → confirm sheet → onSent.
 */
export function InvitePeopleController(props: {
  open: boolean;
  brandId: string;
  brandName: string;
  event: InviteEvent;
  onClose: () => void;
  onSent: (r: InviteSent) => void;
}): React.ReactElement {
  const [step, setStep] = useState<Step>(null);
  const phoneContactsOn = useCanUsePhoneContacts();
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [preselect, setPreselect] = useState<string[]>([]);
  React.useEffect(() => { if (props.open) setStep("menu"); }, [props.open]);
  const people = useInfiniteQuery({
    queryKey: ["invite-entry-book", props.brandId, search],
    enabled: props.open && props.brandId.length > 0,
    queryFn: ({ pageParam }) => listWizardInviteBookPeople(props.brandId, search.trim() || null, pageParam),
    initialPageParam: null as { updatedAt: string; personId: string } | null,
    getNextPageParam: (page) => page.nextCursor,
    staleTime: 15_000,
  });
  const rows = useMemo(() => {
    const byId = new Map<string, BrandPersonSummary>();
    for (const page of people.data?.pages ?? []) for (const p of page.rows) byId.set(p.personId, p);
    return [...byId.values()];
  }, [people.data?.pages]);
  const bookTotal = people.data?.pages[0]?.bookTotal ?? null;
  const close = () => { setStep(null); setPicked(new Set()); props.onClose(); };
  const invitees = rows.filter((p) => picked.has(p.personId)).map(personToInvitee);
  React.useEffect(() => {
    // after a file import, select the saved people once they load
    if (preselect.length === 0) return;
    setPicked(new Set(preselect));
    setPreselect([]);
    setStep("book");
  }, [preselect]);

  return (
    <>
      <InvitePeopleMenuSheet visible={step === "menu"} eventName={props.event.name} bookEmpty={bookTotal === 0}
        onClose={close} onContacts={() => setStep("contacts")} onImportFile={() => setStep("import")}
        onChooseBook={() => setStep("book")} />
      {phoneContactsOn ? (
        <LazyPhoneContactsFlow visible={step === "contacts"} brandId={props.brandId} brandName={props.brandName}
          mode="event" event={props.event} onClose={close}
          onAdded={() => undefined}
          onSent={(r) => { setStep(null); props.onSent(r); props.onClose(); }} />
      ) : null}
      <ContactImportSheet visible={step === "import"} brandId={props.brandId}
        onClose={() => setStep((s) => (s === "import" ? "menu" : s))}
        onDone={(ids) => { void people.refetch(); setPreselect(ids); }} />
      {step === "book" ? <React.Suspense fallback={null}><BookPeoplePickerSheet
        visible={step === "book"}
        onClose={() => setStep("menu")}
        search={search}
        onSearch={setSearch}
        people={rows}
        selected={picked}
        bookCount={bookTotal}
        filteredCount={people.data?.pages[0]?.filteredTotal ?? null}
        pending={people.isPending}
        error={people.isError}
        loadingMore={people.isFetchingNextPage}
        hasMore={people.hasNextPage}
        disabled={false}
        onLoadMore={() => void people.fetchNextPage()}
        onRetry={() => void people.refetch()}
        onToggle={(id) => setPicked((cur) => {
          const next = new Set(cur);
          if (next.has(id)) next.delete(id); else next.add(id);
          return next;
        })}
        onDone={() => { if (picked.size > 0) setStep("confirm"); }}
        selectedCount={picked.size}
        saving={false}
        errorMessage={null}
      /></React.Suspense> : null}
      <LazyTextInvitesConfirmSheet visible={step === "confirm"} brandId={props.brandId} brandName={props.brandName}
        event={props.event} people={invitees} onClose={() => setStep("book")}
        onSent={(r) => { setStep(null); setPicked(new Set()); props.onSent(r); props.onClose(); }} />
    </>
  );
}

export default InvitePeopleController;

const styles = StyleSheet.create({
  menu: { gap: space[3], paddingHorizontal: space[4], paddingBottom: space[4] },
  title: { ...type.h2, color: color.text1 },
  body: { ...type.body, color: color.text2 },
  row: {
    minHeight: 56, flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: space[4], borderRadius: radius.md, borderWidth: 1, borderColor: color.line,
    backgroundColor: color.fill.tabOn,
  },
  rowDisabled: { opacity: 0.4 },
  rowPressed: { opacity: 0.7 },
  rowText: { ...type.body, color: color.text1, fontWeight: "600" },
  chevron: { ...type.body, color: color.text3 },
});
