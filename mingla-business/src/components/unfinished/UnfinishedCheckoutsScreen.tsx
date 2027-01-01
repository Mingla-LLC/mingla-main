/**
 * #4928 S3 — "Unfinished checkouts" (design §3, spec §4.5, SC-E1..E3, SC-E6).
 *
 * Only people who have not paid are listed; the moment someone pays they leave this page (the
 * server lists status 'unfinished' only). The top card totals what came back after reminders.
 * Phone: the recovered card, a Name search and rows. Host web (wide desktop): four stat cards and
 * the Person · Cart · Left · Status table. Colours follow `useHostShellTheme` (dark, like the event pages around it).
 *
 * Contact is never shown or read here (D6-B, I-4928-HOST-NO-CONTACT): each row reads
 * "Contact hidden", and Mingla sends. S4: a sticky "Message all {n}" (only people still waiting)
 * and the sheet's Message open the Blast composer aimed at them (D11-A).
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";

import { radius, space, type } from "../../constants/designSystem";
import { useHostShellTheme, type HostTheme } from "../../hooks/useHostTheme";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import {
  useStopUnfinishedReminders,
  useUnfinishedList,
  useUnfinishedMessageQuote,
  useUnfinishedSummary,
} from "../../hooks/useUnfinishedCheckouts";
import type { UnfinishedPerson, UnfinishedSummary } from "../../services/unfinishedHostService";
import { Icon } from "../ui/Icon";
import { Spinner } from "../ui/Spinner";
import { Toast } from "../ui/Toast";
import { UnfinishedPersonSheet } from "./UnfinishedPersonSheet";
import {
  agoLabel,
  cartSummary,
  moneyMinor,
  personInitials,
  personName,
  rowSubline,
  stepLabel,
  messageAllLabel,
  messageAllNote,
  statusChip,
} from "./unfinishedCopy";
import { unfinishedPalette, type UnfinishedPalette } from "./unfinishedTheme";
import { AvatarLetters } from "../ui/AvatarLetters";

export interface UnfinishedCheckoutsScreenProps {
  /** The server event id the host functions read. */
  eventId: string;
  eventName: string;
  /** The brand role has loaded (until then the page waits). */
  roleReady: boolean;
  /** Marketing manager and up (the server refuses anyone else). */
  canRead: boolean;
  /** Event manager and up: Stop reminders and Turn on. */
  canEdit: boolean;
  onBack: () => void;
  /** Opens this event's Checkout reminders settings (Turn on). */
  onOpenSettings: () => void;
  /** S4: opens the Blast composer for everyone still waiting (null = everyone) or one person. */
  onMessage?: (personId: string | null) => void;
}

const SEARCH_DEBOUNCE_MS = 300;

export const UnfinishedCheckoutsScreen: React.FC<UnfinishedCheckoutsScreenProps> = ({
  eventId,
  eventName,
  roleReady,
  canRead,
  canEdit,
  onBack,
  onOpenSettings,
  onMessage,
}) => {
  const theme = useHostShellTheme();
  const palette = useMemo(() => unfinishedPalette(theme), [theme]);
  const styles = useMemo(() => makeStyles(theme, palette), [theme, palette]);
  const { isWideDesktop } = useResponsiveLayout();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const handle = setTimeout(() => setQuery(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [search]);

  const enabled = roleReady && canRead;
  const summary = useUnfinishedSummary(eventId, enabled);
  const list = useUnfinishedList(eventId, query, enabled);
  // S4: "Message all {n}" counts only the people a message can reach (the counts-only quote), and
  // its subline names the k unsubscribed left out. Read only for a rank that may Message.
  const messageQuote = useUnfinishedMessageQuote(
    eventId,
    null,
    enabled && onMessage !== undefined && summary.data?.flagOn === true && (summary.data?.waiting ?? 0) > 0,
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "success" | "error"; message: string } | null>(null);
  const stop = useStopUnfinishedReminders(eventId, () =>
    setToast({ kind: "error", message: "Couldn't stop reminders. Try again." }),
  );

  const rows = useMemo<UnfinishedPerson[]>(
    () => (list.data?.pages ?? []).flatMap((page) => page.rows),
    [list.data],
  );
  const open = rows.find((r) => r.id === openId) ?? null;
  const nowMs = Date.now();

  const handleStop = useCallback(
    (person: UnfinishedPerson): void => {
      stop.mutate(person.id, {
        onSuccess: () =>
          setToast({ kind: "success", message: `Reminders stopped for ${personName(person)}.` }),
      });
    },
    [stop],
  );

  const fetchMore = useCallback((): void => {
    void list.fetchNextPage();
  }, [list]);
  const refreshing = (summary.isRefetching || list.isRefetching) && !list.isFetchingNextPage;
  const onRefresh = useCallback((): void => {
    void summary.refetch();
    void list.refetch();
    if (messageQuote.isFetched) void messageQuote.refetch();
  }, [list, messageQuote, summary]);

  const header = (
    <View style={styles.header}>
      <Pressable
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel="Back"
        hitSlop={8}
        style={styles.back}
        testID="unfinished-back"
      >
        <Icon name="chevL" size={20} color={theme.text1} />
      </Pressable>
      <View style={styles.headerCopy}>
        {isWideDesktop ? (
          <Text style={styles.eventName} numberOfLines={1}>
            {eventName}
          </Text>
        ) : null}
        <Text style={isWideDesktop ? styles.titleWide : styles.title} numberOfLines={1}>
          Unfinished checkouts
        </Text>
      </View>
    </View>
  );

  if (!roleReady || (enabled && (summary.isLoading || list.isLoading))) {
    return (
      <View style={styles.host} testID="unfinished-loading">
        {header}
        <View style={styles.center}>
          <Spinner size={36} color={theme.spinner} />
        </View>
      </View>
    );
  }

  if (!canRead) {
    return (
      <View style={styles.host} testID="unfinished-no-access">
        {header}
        <View style={styles.center}>
          <Text style={styles.centerText}>
            Unfinished checkouts are for marketing managers and above. Ask your brand admin if you need them.
          </Text>
        </View>
      </View>
    );
  }

  if (summary.isError || list.isError || summary.data === undefined) {
    return (
      <View style={styles.host} testID="unfinished-error">
        {header}
        <View style={styles.center}>
          <Text style={styles.centerText}>We couldn't load unfinished checkouts.</Text>
          <Pressable
            onPress={onRefresh}
            accessibilityRole="button"
            accessibilityLabel="Try again"
            style={styles.secondaryButton}
            testID="unfinished-retry"
          >
            <Text style={styles.secondaryButtonText} numberOfLines={1}>
              Try again
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const s: UnfinishedSummary = summary.data;
  const showCard = s.waiting > 0 || s.recoveredMinor > 0 || s.paidAfterReminder > 0;

  const listHeader = (
    <View style={styles.listHeader}>
      <View style={styles.search}>
        <Icon name="search" size={16} color={theme.text3} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Name"
          placeholderTextColor={theme.text3}
          style={styles.searchInput}
          accessibilityLabel="Search by name"
          autoCorrect={false}
          autoCapitalize="words"
          returnKeyType="search"
          testID="unfinished-search"
        />
      </View>

      {!s.remindersOn ? (
        <View style={styles.offNotice} testID="unfinished-reminders-off">
          <Text style={styles.offText}>Reminders are off for this event</Text>
          {canEdit ? (
            <Pressable
              onPress={onOpenSettings}
              accessibilityRole="button"
              accessibilityLabel="Turn on reminders"
              style={styles.secondaryButton}
              testID="unfinished-turn-on"
            >
              <Text style={styles.secondaryButtonText} numberOfLines={1}>
                Turn on
              </Text>
            </Pressable>
          ) : (
            <Text style={styles.offHint}>An event manager can turn them on in the event's settings.</Text>
          )}
        </View>
      ) : null}

      {showCard ? (
        isWideDesktop ? (
          <View style={styles.kpis} testID="unfinished-kpis">
            {[
              { k: "Still waiting", v: String(s.waiting) },
              { k: "Reminded", v: String(s.reminded) },
              { k: "Paid after a reminder", v: String(s.paidAfterReminder) },
              { k: "Recovered", v: moneyMinor(s.recoveredMinor, s.currency), amount: true },
            ].map((kpi) => (
              <View key={kpi.k} style={styles.kpi}>
                <Text style={styles.kpiKey} numberOfLines={1}>
                  {kpi.k}
                </Text>
                <Text style={[styles.kpiValue, kpi.amount === true && styles.amount]} numberOfLines={1}>
                  {kpi.v}
                </Text>
              </View>
            ))}
          </View>
        ) : (
          <View style={styles.recovered} testID="unfinished-recovered">
            <View style={styles.recoveredMain}>
              <Text style={styles.kpiKey}>Back from reminders</Text>
              <Text style={[styles.big, styles.amount]} numberOfLines={1} testID="unfinished-recovered-amount">
                {moneyMinor(s.recoveredMinor, s.currency)}
              </Text>
            </View>
            <View style={styles.recoveredSide}>
              <Text style={styles.kpiKey}>Sales</Text>
              <Text style={styles.big}>{s.paidAfterReminder}</Text>
            </View>
            <View style={styles.recoveredSide}>
              <Text style={styles.kpiKey}>Waiting</Text>
              <Text style={styles.big}>{s.waiting}</Text>
            </View>
          </View>
        )
      ) : null}

      {isWideDesktop && rows.length > 0 ? (
        <View style={[styles.tableRow, styles.tableHead]}>
          <Text style={[styles.th, styles.colPerson]}>Person</Text>
          <Text style={[styles.th, styles.colCart]}>Cart</Text>
          <Text style={[styles.th, styles.colLeft]}>Left</Text>
          <Text style={[styles.th, styles.colStatus]}>Status</Text>
        </View>
      ) : null}
    </View>
  );

  const chip = (person: UnfinishedPerson): React.ReactElement => {
    const c = statusChip(person, nowMs);
    return (
      <View style={[styles.chip, c.tone === "warn" && styles.chipWarn]}>
        <Text style={[styles.chipText, c.tone === "warn" && styles.chipTextWarn]} numberOfLines={1}>
          {c.label}
        </Text>
      </View>
    );
  };

  const renderRow = ({ item }: { item: UnfinishedPerson }): React.ReactElement =>
    isWideDesktop ? (
      <Pressable
        onPress={() => setOpenId(item.id)}
        accessibilityRole="button"
        accessibilityLabel={`${personName(item)}, ${cartSummary(item.cartLines)}, ${statusChip(item, nowMs).label}`}
        style={({ pressed }) => [styles.tableRow, pressed && styles.pressed]}
        testID={`unfinished-row-${item.id}`}
      >
        <View style={styles.colPerson}>
          <Text style={styles.rowName} numberOfLines={1}>
            {personName(item)}
          </Text>
          <Text style={styles.rowSmall} numberOfLines={1}>
            Contact hidden
          </Text>
        </View>
        <View style={styles.colCart}>
          <Text style={styles.cell} numberOfLines={1}>
            {cartSummary(item.cartLines)}
          </Text>
          <Text style={styles.rowSmall} numberOfLines={1}>
            {moneyMinor(item.totalMinor, item.currency)}
          </Text>
        </View>
        <Text style={[styles.cell, styles.colLeft]} numberOfLines={1}>
          {`${agoLabel(item.leftAt, nowMs)}, at ${stepLabel(item.step)}`}
        </Text>
        <View style={styles.colStatus}>{chip(item)}</View>
      </Pressable>
    ) : (
      <Pressable
        onPress={() => setOpenId(item.id)}
        accessibilityRole="button"
        accessibilityLabel={`${personName(item)}, ${moneyMinor(item.totalMinor, item.currency)}, ${rowSubline(item, nowMs)}, ${statusChip(item, nowMs).label}`}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        testID={`unfinished-row-${item.id}`}
      >
        <View style={styles.avatar}>
          <AvatarLetters style={styles.avatarText}>{personInitials(item)}</AvatarLetters>
        </View>
        <View style={styles.rowCopy}>
          <View style={styles.rowTop}>
            <Text style={styles.rowName} numberOfLines={1}>
              {personName(item)}
            </Text>
            <Text style={styles.rowTotal} numberOfLines={1}>
              {moneyMinor(item.totalMinor, item.currency)}
            </Text>
          </View>
          <Text style={styles.rowSub} numberOfLines={2}>
            {rowSubline(item, nowMs)}
          </Text>
          {chip(item)}
        </View>
      </Pressable>
    );

  return (
    <View style={styles.host} testID="unfinished-screen">
      {header}
      <FlatList
        data={rows}
        keyExtractor={(row) => row.id}
        renderItem={renderRow}
        ListHeaderComponent={listHeader}
        contentContainerStyle={[styles.content, isWideDesktop && styles.contentWide]}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.spinner} />}
        onEndReached={() => {
          if (list.hasNextPage && !list.isFetchingNextPage) fetchMore();
        }}
        onEndReachedThreshold={0.4}
        ListEmptyComponent={
          <View style={styles.empty} testID="unfinished-empty">
            <Text style={styles.centerText}>
              {query.length > 0 ? `No one waiting matches "${query}".` : "Nobody is waiting right now."}
            </Text>
          </View>
        }
        ListFooterComponent={
          list.isFetchingNextPage ? (
            <View style={styles.footer}>
              <Spinner size={24} color={theme.spinner} />
            </View>
          ) : list.isFetchNextPageError ? (
            <Pressable
              onPress={fetchMore}
              accessibilityRole="button"
              accessibilityLabel="Couldn't load more. Try again"
              style={styles.footer}
            >
              <Text style={styles.retryText}>Couldn't load more. Try again</Text>
            </Pressable>
          ) : null
        }
        testID="unfinished-list"
      />

      {onMessage !== undefined && s.waiting > 0 && (messageQuote.data?.reachable ?? 0) > 0 ? (
        <View style={styles.sticky} testID="unfinished-message-all-bar">
          <Pressable
            onPress={() => onMessage(null)}
            accessibilityRole="button"
            accessibilityLabel={`Message all ${messageQuote.data?.reachable ?? 0} people still waiting`}
            style={({ pressed }) => [styles.messageAll, pressed && styles.messageAllPressed]}
            testID="unfinished-message-all"
          >
            <Text style={styles.messageAllText} numberOfLines={1}>
              {messageAllLabel(messageQuote.data?.reachable ?? 0)}
            </Text>
          </Pressable>
          <Text style={styles.messageAllNote} numberOfLines={2} testID="unfinished-message-all-note">
            {messageAllNote(messageQuote.data?.unsubscribed ?? 0)}
          </Text>
        </View>
      ) : null}

      <UnfinishedPersonSheet
        person={open}
        onClose={() => setOpenId(null)}
        canStop={canEdit}
        stopping={stop.isPending}
        onStop={handleStop}
        nowMs={nowMs}
        onMessage={onMessage === undefined ? undefined : (person) => {
          setOpenId(null);
          onMessage(person.id);
        }}
      />

      <Toast
        visible={toast !== null}
        kind={toast?.kind ?? "success"}
        message={toast?.message ?? ""}
        onDismiss={() => setToast(null)}
      />
    </View>
  );
};

const makeStyles = (theme: HostTheme, palette: UnfinishedPalette) =>
  StyleSheet.create({
    host: { flex: 1, backgroundColor: theme.canvas },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: space[2],
      paddingHorizontal: space[4],
      paddingVertical: space[3],
    },
    back: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    headerCopy: { flex: 1, minWidth: 0 },
    eventName: { ...type.caption, color: theme.text3 },
    title: { ...type.h2, color: theme.text1 },
    titleWide: { ...type.title, color: theme.text1 },
    center: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[4], padding: space[6] },
    centerText: { ...type.body, color: theme.text2, textAlign: "center" },
    content: { paddingHorizontal: space[4], paddingBottom: space[10] },
    sticky: {
      paddingHorizontal: space[4],
      paddingTop: space[3],
      paddingBottom: space[4],
      gap: space[1],
      alignItems: "center",
      backgroundColor: theme.canvas,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.line,
    },
    messageAll: {
      alignSelf: "stretch",
      maxWidth: 480,
      width: "100%",
      height: 52,
      borderRadius: radius.full,
      backgroundColor: theme.primaryFill,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: space[5],
    },
    messageAllPressed: { opacity: 0.85 },
    messageAllText: { ...type.body, fontWeight: "600", color: theme.primaryText },
    messageAllNote: { ...type.caption, color: theme.text3 },
    contentWide: { paddingHorizontal: space[6], maxWidth: 1120, width: "100%", alignSelf: "center" },
    listHeader: { gap: space[3], paddingBottom: space[2] },
    search: {
      height: 44,
      borderRadius: radius.md,
      backgroundColor: theme.field,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.fieldBorder,
      flexDirection: "row",
      alignItems: "center",
      gap: space[2],
      paddingHorizontal: space[3],
    },
    searchInput: { flex: 1, ...type.body, color: theme.text1, paddingVertical: 0 },
    offNotice: {
      backgroundColor: theme.neutralFill,
      borderColor: theme.line,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: radius.lg,
      padding: space[4],
      gap: space[3],
    },
    offText: { ...type.body, fontWeight: "600", color: theme.text1 },
    offHint: { ...type.caption, color: theme.text3 },
    secondaryButton: {
      height: 44,
      borderRadius: radius.full,
      borderWidth: 1,
      borderColor: theme.secondaryBorder,
      backgroundColor: theme.secondaryFill,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: space[5],
      alignSelf: "stretch",
    },
    secondaryButtonText: { ...type.body, fontWeight: "600", color: theme.secondaryText },
    recovered: {
      flexDirection: "row",
      alignItems: "center",
      gap: space[3],
      padding: space[4],
      borderRadius: radius.lg,
      backgroundColor: theme.field,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.line,
    },
    recoveredMain: { flex: 1, minWidth: 0 },
    recoveredSide: { paddingLeft: space[3], borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.line },
    kpis: { flexDirection: "row", gap: space[3] },
    kpi: {
      flex: 1,
      minWidth: 0,
      padding: space[4],
      gap: space[1],
      borderRadius: radius.lg,
      backgroundColor: theme.field,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.line,
    },
    kpiKey: { ...type.caption, color: theme.text3 },
    kpiValue: { ...type.h1, color: theme.text1 },
    big: { ...type.h1, color: theme.text1 },
    amount: { color: palette.amount },
    row: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: space[3],
      paddingVertical: space[3],
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.line,
    },
    pressed: { opacity: 0.7 },
    avatar: {
      width: 36,
      height: 36,
      borderRadius: radius.full,
      backgroundColor: palette.raised,
      alignItems: "center",
      justifyContent: "center",
    },
    avatarText: { ...type.caption, color: theme.text2 },
    rowCopy: { flex: 1, minWidth: 0, gap: 2 },
    rowTop: { flexDirection: "row", justifyContent: "space-between", gap: space[2] },
    rowName: { ...type.row, color: theme.text1, flexShrink: 1 },
    rowTotal: { ...type.row, color: theme.text1 },
    rowSub: { ...type.caption, color: theme.text2 },
    rowSmall: { ...type.caption, color: theme.text3 },
    chip: {
      alignSelf: "flex-start",
      marginTop: space[1],
      paddingHorizontal: space[2],
      paddingVertical: 2,
      borderRadius: radius.full,
      backgroundColor: palette.chipFill,
    },
    chipWarn: { backgroundColor: palette.warnFill },
    chipText: { ...type.caption, fontWeight: "600", color: palette.chipText },
    chipTextWarn: { color: palette.warnText },
    tableHead: { borderBottomColor: theme.line, paddingVertical: space[2] },
    tableRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: space[4],
      paddingVertical: space[3],
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.line,
    },
    th: { ...type.label, color: theme.text3 },
    cell: { ...type.small, color: theme.text1 },
    colPerson: { flex: 2, minWidth: 0 },
    colCart: { flex: 2, minWidth: 0 },
    colLeft: { flex: 2, minWidth: 0 },
    colStatus: { flex: 2, minWidth: 0 },
    empty: { paddingVertical: space[8], alignItems: "center" },
    footer: { paddingVertical: space[4], alignItems: "center", minHeight: 44, justifyContent: "center" },
    retryText: { ...type.small, color: theme.text2 },
  });
