// Issue #4270 (Wave 4): the brand's plan in its Brand group. Timeline by week or
// a month grid. Hosts see Mingla as "Mingla", never a staff name (D19). Titles
// wrap and are never cut. Links open only when they pass the same check the
// server applies.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { color, radius, space } from "../../constants/designSystem";
import { useBrandPlan, useBrandPlanWrites } from "../../hooks/useBrandPlan";
import { useBusinessMediaTranslation } from "../../i18n";
import { addPlanEnglish } from "../../i18n/brandPlanEnglish";
import {
  addIsoDays,
  addMonths,
  BRAND_PLAN_TITLE_LIMIT,
  BrandPlanError,
  brandPlanErrorKey,
  brandPlanMonthGrid,
  brandPlanWeeks,
  isBrandPlanLink,
  localIsoDay,
  mapBrandPlanError,
  type BrandPlanItem,
} from "../../services/brandPlanService";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";
import { Toast } from "../ui/Toast";
import { BrandPlanAddSheet, type BrandPlanEdit } from "./BrandPlanAddSheet";

// The plan's English words load with the plan, not with every screen.
addPlanEnglish();

// The chat screen refreshes the plan through this lazy module, so the plan's
// query keys never load with the chat (#3493 bundle gate).
export { refreshBrandPlan } from "../../hooks/useBrandPlan";

interface Props {
  brandId: string;
  /** In the wide web rail: no back button, and the form sits in the rail. */
  compact?: boolean;
  onBack?: () => void;
}

const MAX_DOTS = 3;
const SHEET_GONE_SAFETY_MS = 3000;
// The sheet unmounts this long after it is hidden (SheetMobile UNMOUNT_DELAY_MS; web 220).
const SHEET_UNMOUNT_MS = 280;
// #4420 design: a status pill's tone (done green, in progress amber, booked blue).
const STATE_TONE: Record<string, "ok" | "wip" | "sch"> = {
  done: "ok", posted: "ok", happened: "ok",
  doing: "wip", being_made: "wip", in_review: "wip",
  scheduled: "sch", on_mingla: "sch", live: "sch",
};
const KNOWN_STATES = new Set(["planned", "being_made", "in_review", "scheduled", "posted", "todo", "doing", "done", "live", "draft", "happened", "on_mingla"]);

export function BrandPlanPanel({ brandId, compact = false, onBack }: Props): React.ReactElement {
  const { t, language } = useBusinessMediaTranslation();
  const insets = useSafeAreaInsets();
  const deviceToday = localIsoDay();
  const [segment, setSegment] = useState<"timeline" | "calendar">("timeline");
  const [month, setMonth] = useState(deviceToday.slice(0, 7));
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [form, setForm] = useState<{ edit: BrandPlanEdit | null; initialDate: string | null } | null>(null);
  const [menuItem, setMenuItem] = useState<BrandPlanItem | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [toast, setToast] = useState<{ kind: "success" | "warn" | "error"; message: string } | null>(null);
  // The words stay on the card while it slides away, so it never shows blank.
  const lastToast = useRef(toast);
  if (toast) lastToast.current = toast;
  const shownToast = toast ?? lastToast.current;
  const grid = useMemo(() => brandPlanMonthGrid(month), [month]);
  const windowFrom = segment === "timeline" ? addIsoDays(deviceToday, -7) : grid[0];
  const windowTo = segment === "timeline" ? addIsoDays(deviceToday, 90) : grid[grid.length - 1];
  const query = useBrandPlan(brandId, windowFrom, windowTo);
  const { remove } = useBrandPlanWrites(brandId);
  const plan = query.data;
  const today = plan?.today ?? deviceToday;
  const items = useMemo(() => plan?.items ?? [], [plan]);
  const weeks = useMemo(() => brandPlanWeeks(items, today), [items, today]);
  const byDay = useMemo(() => {
    const map = new Map<string, BrandPlanItem[]>();
    for (const item of items) map.set(item.on, [...(map.get(item.on) ?? []), item]);
    return map;
  }, [items]);
  const notAvailable = query.error instanceof BrandPlanError && query.error.code === "not_found";

  const dayWords = (iso: string, options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
  const itemDay = (iso: string): string => dayWords(iso, { weekday: "short", day: "numeric", month: "short" });

  const openLink = (url: string): void => {
    if (!isBrandPlanLink(url)) return;
    void Linking.openURL(url).catch(() => setToast({ kind: "error", message: t("plan.link_failed") }));
  };
  // iOS shows one native modal at a time: the menu, the form and the words
  // (Toast) are each one. A second one raised while another is still up is
  // dropped, and the screen stops answering (W4 retest P0-1, P2-A). So nothing
  // opens until the one before it has really gone: each sheet reports that
  // (Sheet onDismissed), and whatever waits for it runs then.
  const leaving = useRef({ menu: false, form: false });
  const waiting = useRef<(() => void)[]>([]);
  const whenSheetsGone = (next: () => void): void => {
    if (leaving.current.menu || leaving.current.form) waiting.current.push(next);
    else next();
  };
  const sheetGone = (which: "menu" | "form"): void => {
    leaving.current[which] = false;
    if (leaving.current.menu || leaving.current.form) return;
    const queued = waiting.current;
    waiting.current = [];
    for (const next of queued) next();
  };
  // Safety only: if a sheet never reports that it has gone, the plan must not
  // stay shut. Its clock starts only once the sheet has really closed: from the
  // commit that hides it, after the sheet's own unmount timer (set first, in the
  // sheet's effect). A stalled JS thread can then never fire the release in the
  // same batch as the sheet's close, which would raise a second native modal
  // while iOS still holds the first (W6 retest P3-1).
  const closing = useRef({ menu: 0, form: 0 });
  const startLeaving = (which: "menu" | "form"): void => {
    leaving.current[which] = true;
    ++closing.current[which];
  };
  const armSafety = (which: "menu" | "form"): void => {
    if (!leaving.current[which]) return;
    const token = closing.current[which];
    const still = (): boolean => closing.current[which] === token && leaving.current[which];
    setTimeout(() => { if (still()) setTimeout(() => { if (still()) sheetGone(which); }, SHEET_GONE_SAFETY_MS); }, SHEET_UNMOUNT_MS);
  };
  const menuShown = menuItem !== null;
  const formShown = form !== null;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- armSafety reads refs only
  useEffect(() => { if (!menuShown) armSafety("menu"); }, [menuShown]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- armSafety reads refs only
  useEffect(() => { if (!formShown) armSafety("form"); }, [formShown]);
  const closeMenu = (): void => {
    if (menuItem !== null) startLeaving("menu");
    setMenuItem(null);
    setConfirmRemove(false);
  };
  const closeForm = (): void => {
    // In the wide rail the form is not a sheet, so there is nothing to wait for.
    if (form !== null && !compact) startLeaving("form");
    setForm(null);
  };
  const say = (next: NonNullable<typeof toast>): void => whenSheetsGone(() => setToast(next));
  const openMenu = (item: BrandPlanItem): void => whenSheetsGone(() => setMenuItem(item));
  const openForm = (next: NonNullable<typeof form>): void => whenSheetsGone(() => setForm(next));
  const openEdit = (field: BrandPlanEdit["field"], item: BrandPlanItem): void => {
    closeMenu();
    openForm({ edit: { field, item }, initialDate: null });
  };
  async function confirmRemoval(item: BrandPlanItem): Promise<void> {
    try {
      await remove.mutateAsync(item);
      closeMenu();
      say({ kind: "success", message: t("plan.removed") });
    } catch (cause) {
      closeMenu();
      say({ kind: "error", message: t(`plan.${brandPlanErrorKey(mapBrandPlanError(cause), "save_failed")}`) });
    }
  }

  const row = (item: BrandPlanItem): React.ReactElement => {
    const stateWords = KNOWN_STATES.has(item.state) ? t(`plan.state_${item.state}`) : item.state_words;
    const byWords = item.mine ? t("plan.by_you") : item.by === "host" ? t("plan.by_team") : t("plan.by_mingla");
    const liveUrl = item.live_url && isBrandPlanLink(item.live_url) ? item.live_url : null;
    const tone = STATE_TONE[item.state];
    const isToday = item.on === today;
    return (
      <Pressable
        key={`${item.kind}-${item.id}`}
        onLongPress={item.can_edit ? () => openMenu(item) : undefined}
        style={[styles.row, item.on < today && styles.rowPast]}
        testID={`brand-plan-item-${item.id}`}
        accessibilityLabel={`${item.title}, ${itemDay(item.on)}, ${t(`plan.kind_${item.kind}`)}, ${stateWords}, ${byWords}`}
      >
        <View style={styles.rowTop}>
          {/* #4420 design: the date tile; today is the white tile. */}
          <View style={[styles.dateTile, isToday && styles.dateTileToday]} accessibilityElementsHidden>
            <Text style={[styles.dateTileDay, isToday && styles.dateTileTextToday]}>{Number(item.on.slice(8))}</Text>
            <Text style={[styles.dateTileWeekday, isToday && styles.dateTileTextToday]}>{dayWords(item.on, { weekday: "short" })}</Text>
          </View>
          <View style={styles.rowCopy}>
            <Text style={styles.rowTitle}>{item.title}</Text>
            <View style={styles.rowPills}>
              <View style={styles.kindPill}><Text style={styles.kindPillText}>{t(`plan.kind_${item.kind}`)}</Text></View>
              <View style={[styles.chip, tone === "ok" && styles.chipOk, tone === "wip" && styles.chipWip, tone === "sch" && styles.chipSch]}>
                <View style={[styles.chipDot, tone === "ok" && styles.dotOk, tone === "wip" && styles.dotWip, tone === "sch" && styles.dotSch]} />
                <Text style={[styles.chipText, tone === "ok" && styles.chipTextOk, tone === "wip" && styles.chipTextWip, tone === "sch" && styles.chipTextSch]}>{stateWords}</Text>
              </View>
              <Text style={styles.rowMeta}>{byWords}</Text>
            </View>
          </View>
          {item.can_edit ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("plan.menu_a11y", { title: item.title })} hitSlop={4} onPress={() => openMenu(item)} style={styles.menuButton} testID={`brand-plan-menu-${item.id}`}>
              <Icon name="moreH" size={18} color={color.text2} />
            </Pressable>
          ) : null}
        </View>
        {item.link || liveUrl || item.can_edit ? (
          <View style={styles.rowLinks}>
            {item.link ? (
              <Pressable accessibilityRole="link" accessibilityLabel={t("plan.open_link_a11y", { title: item.title })} onPress={() => { if (item.link) openLink(item.link.url); }} style={styles.linkButton} testID={`brand-plan-open-${item.id}`}>
                <Text style={styles.linkText}>{`↗ ${item.link.site}`}</Text>
              </Pressable>
            ) : null}
            {liveUrl ? (
              <Pressable accessibilityRole="link" accessibilityLabel={t("plan.view_post")} onPress={() => openLink(liveUrl)} style={styles.linkButton}>
                <Text style={styles.linkText}>{`↗ ${t("plan.view_post")}`}</Text>
              </Pressable>
            ) : null}
            {item.can_edit ? (
              <Pressable accessibilityRole="button" accessibilityLabel={item.link ? t("plan.change_link") : t("plan.add_link")} onPress={() => openEdit("link", item)} style={styles.linkEdit} testID={`brand-plan-link-edit-${item.id}`}>
                <Text style={styles.linkEditText}>{item.link ? t("plan.change_link") : t("plan.add_link")}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </Pressable>
    );
  };

  const todayLine = (
    <View style={styles.todayLine} testID="brand-plan-today">
      <View style={styles.todayRule} />
      <Text style={styles.todayText}>{t("plan.today")}</Text>
      <View style={styles.todayRule} />
    </View>
  );

  const timeline = items.length === 0 ? (
    <View style={styles.state}><Icon name="calendar" size={42} color={color.text3} /><Text style={styles.stateText} testID="brand-plan-empty">{t("plan.empty")}</Text></View>
  ) : (
    <ScrollView style={styles.scrollFlex} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} testID="brand-plan-timeline">
      {weeks.map((week) => (
        <View key={week.key} style={styles.week}>
          <Text style={styles.weekLabel}>{week.label === "this" ? t("plan.this_week") : week.label === "next" ? t("plan.next_week") : t("plan.week_of", { date: dayWords(week.key, { day: "numeric", month: "short" }) })}</Text>
          {week.items.map((item, index) => (
            <React.Fragment key={`${item.kind}-${item.id}`}>
              {index === week.todayIndex ? todayLine : null}
              {row(item)}
            </React.Fragment>
          ))}
          {week.todayIndex >= week.items.length ? todayLine : null}
        </View>
      ))}
    </ScrollView>
  );

  const dayItems = pickedDay ? byDay.get(pickedDay) ?? [] : [];
  const calendar = (
    <ScrollView style={styles.scrollFlex} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} testID="brand-plan-calendar">
      <View style={styles.monthBar}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("plan.prev_month_a11y")} onPress={() => { setMonth(addMonths(month, -1)); setPickedDay(null); }} style={styles.menuButton}><Icon name="arrowL" size={18} color={color.text1} /></Pressable>
        <Text style={styles.monthTitle} accessibilityRole="header">{dayWords(`${month}-15`, { month: "long", year: "numeric" })}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t("plan.next_month_a11y")} onPress={() => { setMonth(addMonths(month, 1)); setPickedDay(null); }} style={styles.menuButton}><Icon name="chevR" size={18} color={color.text1} /></Pressable>
      </View>
      <View style={styles.gridRow}>
        {grid.slice(0, 7).map((day) => <Text key={day} style={styles.weekday}>{dayWords(day, { weekday: "narrow" })}</Text>)}
      </View>
      <View style={styles.grid}>
        {grid.map((day) => {
          const list = byDay.get(day) ?? [];
          const extra = list.length - MAX_DOTS;
          return (
            <Pressable
              key={day}
              accessibilityRole="button"
              accessibilityLabel={t("plan.day_a11y", { date: dayWords(day, { weekday: "long", day: "numeric", month: "long" }), n: list.length })}
              accessibilityState={{ selected: pickedDay === day }}
              onPress={() => setPickedDay(day)}
              style={[styles.dayCell, day === today && styles.dayCellToday, pickedDay === day && styles.dayCellPicked]}
              testID={`brand-plan-day-${day}`}
            >
              <Text style={[styles.dayNumber, !day.startsWith(month) && styles.dayNumberOther, day === today && styles.dayNumberToday, day === today && styles.dateTileTextToday]}>{Number(day.slice(8))}</Text>
              <View style={styles.dots}>
                {list.slice(0, MAX_DOTS).map((item) => {
                  const tone = STATE_TONE[item.state];
                  return <View key={`${item.kind}-${item.id}`} style={[styles.dot, tone === "ok" && styles.dotOk, tone === "wip" && styles.dotWip, tone === "sch" && styles.dotSch, day === today && styles.dotOnToday]} />;
                })}
                {extra > 0 ? <Text style={styles.dotMore}>{t("plan.more", { n: extra })}</Text> : null}
              </View>
            </Pressable>
          );
        })}
      </View>
      {pickedDay ? (
        dayItems.length ? <View style={styles.week}>{dayItems.map(row)}</View> : <Text style={styles.stateText} testID="brand-plan-day-empty">{t("plan.day_empty")}</Text>
      ) : null}
    </ScrollView>
  );

  const body = query.isLoading ? (
    <View style={styles.list} accessibilityLabel={t("plan.loading")} testID="brand-plan-loading">
      {Array.from({ length: 4 }, (_, index) => <View key={index} style={styles.skeleton} />)}
      <ActivityIndicator color={color.text2} />
    </View>
  ) : notAvailable ? (
    <View style={styles.state}><Text style={styles.stateText} testID="brand-plan-not-available">{t("plan.not_available")}</Text></View>
  ) : query.isError && !plan ? (
    <View style={styles.state}>
      <Text style={styles.stateText} testID="brand-plan-error">{t("plan.load_error")}</Text>
      <Button label={t("plan.try_again")} variant="secondary" onPress={() => void query.refetch()} testID="brand-plan-retry" />
    </View>
  ) : segment === "timeline" ? timeline : calendar;

  const inlineForm = compact && form !== null;
  const canAdd = plan?.can_add === true && !notAvailable;
  const addDate = pickedDay && pickedDay >= today ? pickedDay : null;

  return (
    <View style={styles.root} testID="brand-plan-panel">
      {!inlineForm ? (
        <>
          {!compact ? (
            <View style={styles.header}>
              {onBack ? <Pressable accessibilityRole="button" accessibilityLabel={t("plan.back")} onPress={onBack} style={styles.iconButton} testID="brand-plan-back"><Icon name="arrowL" size={18} color={color.text1} /></Pressable> : null}
              <View style={styles.headerCopy}>
                <Text style={styles.title} accessibilityRole="header">{t("plan.pill")}</Text>
                {plan?.brand.name ? <Text style={styles.subtitle}>{plan.brand.name}</Text> : null}
              </View>
            </View>
          ) : null}
          {/* #4420 design: who sees the plan. */}
          <View style={styles.privateNote} testID="brand-plan-private-note">
            <Icon name="shield" size={13} color={color.text3} />
            <Text style={styles.privateNoteText}>{t("plan.private_note")}</Text>
          </View>
          <View accessibilityRole="tablist" style={styles.tabs}>
            {(["timeline", "calendar"] as const).map((value) => (
              <Pressable key={value} accessibilityRole="tab" accessibilityLabel={t(`plan.seg_${value}`)} accessibilityState={{ selected: segment === value }} onPress={() => setSegment(value)} style={[styles.tab, segment === value && styles.tabActive]} testID={`brand-plan-seg-${value}`}>
                <Text style={[styles.tabText, segment === value && styles.tabTextActive]}>{t(`plan.seg_${value}`)}</Text>
              </Pressable>
            ))}
          </View>
          {body}
          {canAdd && form === null && menuItem === null ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("plan.submit")} onPress={() => openForm({ edit: null, initialDate: addDate })} style={[styles.fab, { bottom: insets.bottom + space[4] }]} testID="brand-plan-add">
              <Icon name="plus" size={18} color={color.ink} />
              <Text style={styles.fabText}>{t("plan.add_fab")}</Text>
            </Pressable>
          ) : null}
        </>
      ) : null}

      <BrandPlanAddSheet
        visible={form !== null}
        inline={compact}
        brandId={brandId}
        today={today}
        titleMax={plan?.title_max ?? BRAND_PLAN_TITLE_LIMIT}
        initialDate={form?.initialDate ?? null}
        edit={form?.edit ?? null}
        onClose={closeForm}
        onDone={(key) => { closeForm(); say({ kind: "success", message: t(`plan.${key}`) }); }}
        onStale={(key) => { closeForm(); say({ kind: "warn", message: t(`plan.${key}`) }); }}
        onDismissed={() => sheetGone("form")}
      />

      <Sheet visible={menuItem !== null} onClose={closeMenu} onDismissed={() => sheetGone("menu")} snapPoint="half" dismissDisabled={remove.isPending} testID="brand-plan-menu-sheet">
        {menuItem ? (
          <View style={styles.menu}>
            <Text style={styles.menuTitle}>{menuItem.title}</Text>
            {confirmRemove ? (
              <>
                <Text style={styles.stateText}>{t("plan.remove_confirm")}</Text>
                <Button label={t("plan.remove")} variant="destructive" fullWidth loading={remove.isPending} disabled={remove.isPending} onPress={() => void confirmRemoval(menuItem)} testID="brand-plan-remove-confirm" />
                <Button label={t("plan.cancel")} variant="ghost" fullWidth disabled={remove.isPending} onPress={() => setConfirmRemove(false)} />
              </>
            ) : (
              <>
                <Button label={t("plan.change_date")} variant="secondary" fullWidth onPress={() => openEdit("date", menuItem)} testID="brand-plan-change-date" />
                <Button label={t("plan.change_link")} variant="secondary" fullWidth onPress={() => openEdit("link", menuItem)} testID="brand-plan-change-link" />
                <Button label={t("plan.remove")} variant="destructiveOutline" fullWidth onPress={() => setConfirmRemove(true)} testID="brand-plan-remove" />
              </>
            )}
          </View>
        ) : <View />}
      </Sheet>

      <Toast visible={toast !== null} kind={shownToast?.kind ?? "success"} message={shownToast?.message ?? ""} onDismiss={() => setToast(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  scrollFlex: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4], paddingVertical: space[4], borderBottomWidth: 1, borderBottomColor: color.line },
  iconButton: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.line, backgroundColor: color.fill.inset },
  headerCopy: { flex: 1, minWidth: 0 },
  title: { color: color.text1, fontSize: 18, fontWeight: "800" },
  subtitle: { color: color.text3, fontSize: 12, marginTop: 2 },
  tabs: { minHeight: 56, flexDirection: "row", gap: 4, alignItems: "center", paddingHorizontal: space[2], borderBottomWidth: 1, borderBottomColor: color.line },
  tab: { minHeight: 44, flex: 1, alignItems: "center", justifyContent: "center", borderRadius: radius.full },
  tabActive: { borderWidth: 1, borderColor: color.lineStrong, backgroundColor: color.fill.tabOn },
  tabText: { color: color.text3, fontSize: 13, fontWeight: "700" },
  tabTextActive: { color: color.text1, fontWeight: "800" },
  state: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[4], padding: space[6] },
  stateText: { color: color.text2, textAlign: "center", lineHeight: 20 },
  list: { padding: space[4], gap: space[4], paddingBottom: 96 },
  skeleton: { height: 72, borderRadius: radius.lg, backgroundColor: color.fill.inset },
  week: { gap: space[2] },
  weekLabel: { color: color.text3, fontSize: 12, fontWeight: "800" },
  row: { gap: space[1], padding: space[3], borderRadius: 20, borderWidth: 1, borderColor: color.line, borderTopColor: color.lineStrong, backgroundColor: color.card },
  rowTop: { flexDirection: "row", alignItems: "flex-start", gap: space[2] },
  rowCopy: { flex: 1, minWidth: 0, gap: 4 },
  rowTitle: { color: color.text1, fontSize: 15, lineHeight: 20, fontWeight: "700" },
  rowMeta: { color: color.text3, fontSize: 12, lineHeight: 16 },
  chip: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: space[2], paddingVertical: 2, borderRadius: radius.full, backgroundColor: color.fill.tile },
  chipText: { color: color.text2, fontSize: 12, fontWeight: "600" },
  // #4420 design: status tones, date tiles, kind pill, private note.
  chipOk: { backgroundColor: color.successTint },
  chipWip: { backgroundColor: color.warningTint },
  chipSch: { backgroundColor: color.infoTint },
  chipTextOk: { color: color.successText },
  chipTextWip: { color: color.warningText },
  chipTextSch: { color: color.infoText },
  chipDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.text3 },
  dotOk: { backgroundColor: color.success },
  dotWip: { backgroundColor: color.warning },
  dotSch: { backgroundColor: color.text2 },
  dotOnToday: { backgroundColor: color.ink },
  rowPast: { opacity: 0.75 },
  rowPills: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 2 },
  kindPill: { paddingHorizontal: space[2], paddingVertical: 2, borderRadius: radius.full, borderWidth: 1, borderColor: color.lineStrong },
  kindPillText: { color: color.text2, fontSize: 12, fontWeight: "600" },
  dateTile: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.tile },
  dateTileToday: { backgroundColor: color.paper },
  dateTileDay: { color: color.text1, fontSize: 17, fontWeight: "700", fontVariant: ["tabular-nums"] },
  dateTileWeekday: { color: color.text3, fontSize: 11, fontWeight: "600", marginTop: 1 },
  dateTileTextToday: { color: color.ink },
  dayCellToday: { backgroundColor: color.paper },
  privateNote: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: space[4], paddingTop: space[2] },
  privateNoteText: { color: color.text3, fontSize: 12 },
  menuButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  rowLinks: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  linkButton: { minHeight: 44, justifyContent: "center", paddingHorizontal: space[4], borderRadius: radius.full, backgroundColor: color.fill.tile },
  linkText: { color: color.text1, fontSize: 13, fontWeight: "700" },
  linkEdit: { minHeight: 44, justifyContent: "center", paddingHorizontal: space[2] },
  linkEditText: { color: color.text1, fontSize: 13, fontWeight: "700" },
  todayLine: { flexDirection: "row", alignItems: "center", gap: space[2] },
  todayRule: { flex: 1, height: 1, backgroundColor: color.paper },
  todayText: { color: color.text1, fontSize: 11, fontWeight: "800" },
  monthBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  monthTitle: { color: color.text1, fontSize: 15, fontWeight: "800" },
  gridRow: { flexDirection: "row" },
  weekday: { flex: 1, textAlign: "center", color: color.text3, fontSize: 11, fontWeight: "700" },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  dayCell: { width: `${100 / 7}%`, minHeight: 52, alignItems: "center", paddingVertical: 4, gap: 3, borderRadius: radius.md },
  dayCellPicked: { backgroundColor: color.fill.tabOn },
  dayNumber: { color: color.text1, fontSize: 13, fontWeight: "600" },
  dayNumberOther: { color: color.text3 },
  dayNumberToday: { color: color.text1, fontWeight: "800" },
  dots: { minHeight: 10, flexDirection: "row", alignItems: "center", gap: 2 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: color.paper },
  dotMore: { color: color.text3, fontSize: 9, fontWeight: "700" },
  fab: { position: "absolute", right: space[4], minHeight: 48, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: space[6], borderRadius: radius.full, backgroundColor: color.paper },
  fabText: { color: color.ink, fontSize: 14, fontWeight: "800" },
  menu: { padding: space[4], gap: space[2] },
  menuTitle: { color: color.text1, fontSize: 16, lineHeight: 22, fontWeight: "800" },
});
