/**
 * #5023 — the City report (approved design ~/.mingla-private/city-report): the answer first, then
 * the night as a timeline, then what to do, then the evidence.
 *
 *   one night      event, RSVP, and one date of an experience
 *   dates          "Your next 4 dates" or "Other dates", one tap from the night
 *   venue          a week strip, plus "Venues you watch" (the existing CompetitorWatchSection)
 *
 * Phone: events open a sheet. Wide desktop: moves, the chosen event and the sources sit beside the
 * list, so nothing opens over the page.
 */
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { radius, space, type } from "../../constants/designSystem";
import type { HostTheme } from "../../hooks/useHostTheme";
import { useCityReport, useCityReportHide } from "../../hooks/useCityReport";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { CityReportNotAllowedError } from "../../services/cityReportService";
import type { CityReport, CityReportDate, CityReportItem, CityReportSelf } from "../../types/cityReport";
import {
  axisLabels,
  compareDates,
  dateCheckedLine,
  countedItems,
  dateRowLine,
  datelessCopy,
  datesHeadline,
  datesToPromote,
  filterOptions,
  fullTime,
  isBigDraw,
  itemTime,
  lateTablesAdvice,
  listOrder,
  nightHeadline,
  offlineNote,
  openLaterAdvice,
  partFor,
  plural,
  promoteDatesLine,
  reportNotes,
  shortDate,
  shortTime,
  summariseDates,
  timelineItems,
  todayIn,
  venueDayHeadline,
  weekdayName,
  weekHeadline,
  windowPosition,
  zonedMoment,
  type CityReportCopy,
  type CityReportFilter,
} from "../../utils/cityReport";
import type { CityReportKind, CityReportView } from "../../utils/cityReportRoute";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { DesktopColumns } from "../ui/DesktopCanvas";
import { Icon } from "../ui/Icon";
import { Skeleton } from "../ui/Skeleton";
import { Toast } from "../ui/Toast";
import { useShareNetworkState } from "../ui/useShareNetworkState";
import { CityReportEventDetail, CityReportEventSheet, CityReportSourcesSheet, PRIVATE_NOTE } from "./CityReportSheets";
import { ItemRow, ReportButton, ReportCard, ReportNote, SourceRows } from "./cityReportParts";
import { cityReportPalette, useCityReportTheme, type CityReportPalette } from "./cityReportTheme";

const LazyCompetitorWatchSection = React.lazy(() =>
  import("../venue/insights/CompetitorWatchSection").then((m) => ({ default: m.CompetitorWatchSection })),
);

export interface CityReportScreenProps {
  kind: CityReportKind;
  id: string;
  brandId: string;
  initialView?: CityReportView;
  onBack: () => void;
  /** Each opens a real screen, and is absent when this person cannot use it. */
  onEditTime?: () => void;
  onPromote?: () => void;
  onAddLocation?: () => void;
}

type Styled = { theme: HostTheme; palette: CityReportPalette };

export const CityReportScreen: React.FC<CityReportScreenProps> = ({
  kind,
  id,
  brandId,
  initialView = "night",
  onBack,
  onEditTime,
  onPromote,
  onAddLocation,
}) => {
  const theme = useCityReportTheme();
  const palette = useMemo(() => cityReportPalette(theme), [theme]);
  const { isWideDesktop } = useResponsiveLayout();
  const online = useShareNetworkState();
  const venue = kind === "venue";

  const [view, setView] = useState<CityReportView>(initialView);
  const [comparing, setComparing] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [tab, setTab] = useState<"city" | "watch">("city");
  const [filter, setFilter] = useState<CityReportFilter>("main");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [toast, setToast] = useState<{ kind: "success" | "error"; message: string } | null>(null);

  const base = useMemo(
    () => ({ brandId, offeringId: venue ? null : id, venueId: venue ? id : null, place: null }),
    [brandId, id, venue],
  );
  const main = useCityReport(useMemo(() => ({ ...base, dates: null }), [base]));
  const mainReport = main.data;
  // Compare: a single date gets the same weekday either side, three dates at most.
  const wider = useMemo<string[] | null>(() => {
    if (!comparing || mainReport === undefined || mainReport.dates.length !== 1) return null;
    const dates = compareDates([mainReport.dates[0].date], todayIn(mainReport.timezone, Date.now()));
    return dates.length > 1 ? dates : null;
  }, [comparing, mainReport]);
  const compare = useCityReport(useMemo(() => (wider === null ? null : { ...base, dates: wider }), [base, wider]));
  const active = wider === null ? main : compare;
  const report = active.data;
  const hide = useCityReportHide(brandId);

  const fallbackDate = venue && report !== undefined ? weekHeadline(report).date : null;
  const ownDate = mainReport?.dates[0]?.date ?? null;
  const date =
    report?.dates.find((entry) => entry.date === (picked ?? fallbackDate ?? ownDate)) ?? report?.dates[0] ?? null;

  const back = useCallback((): void => {
    if (view === "night" && (initialView === "dates" || comparing)) {
      setView("dates");
      return;
    }
    if (view === "dates" && comparing) {
      setComparing(false);
      setPicked(null);
      setView("night");
      return;
    }
    onBack();
  }, [comparing, initialView, onBack, view]);

  const choose = useCallback((next: string): void => {
    setPicked(next);
    setFilter("main");
    setOpenKey(null);
    setView("night");
  }, []);

  const reportId = report?.reportId ?? null;
  const change = useCallback(
    (itemKeys: string[], hidden: boolean): void => {
      if (reportId === null) return;
      hide.mutate(
        { reportId, itemKeys, hidden },
        {
          onSuccess: () => {
            if (hidden) setOpenKey(null);
            setToast({ kind: "success", message: hidden ? "Hidden from your report" : "Back in your report" });
          },
          onError: () =>
            setToast({
              kind: "error",
              message: hidden ? "Couldn't hide this event. Try again." : "Couldn't bring it back. Try again.",
            }),
        },
      );
    },
    [hide, reportId],
  );

  const shell = (children: React.ReactNode): React.ReactElement => (
    <View style={[styles.host, { backgroundColor: theme.canvas }]}>
      <View style={styles.header}>
        <Pressable onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={styles.back} testID="city-report-back">
          <Icon name="chevL" size={22} color={theme.text1} />
        </Pressable>
        <Text style={[styles.headerText, { color: theme.text1 }]} accessibilityRole="header">
          City report
        </Text>
      </View>
      <ScrollView
        contentContainerStyle={[styles.scroll, isWideDesktop ? styles.scrollWide : null]}
        refreshControl={
          <RefreshControl refreshing={active.isRefetching} onRefresh={() => void active.refetch()} tintColor={theme.spinner} />
        }
        testID="city-report-screen"
      >
        {venue ? (
          <View style={styles.chips}>
            <Chip theme={theme} palette={palette} label="In the city" selected={tab === "city"} onPress={() => setTab("city")} />
            <Chip theme={theme} palette={palette} label="Venues you watch" selected={tab === "watch"} onPress={() => setTab("watch")} />
          </View>
        ) : null}
        {children}
      </ScrollView>
      <Toast
        visible={toast !== null}
        kind={toast?.kind ?? "success"}
        message={toast?.message ?? ""}
        onDismiss={() => setToast(null)}
      />
    </View>
  );

  if (venue && tab === "watch") {
    return shell(
      <React.Suspense fallback={<LoadingBlock />}>
        <LazyCompetitorWatchSection
          brandId={brandId}
          venueListingId={id}
          venueCity={report?.city ?? null}
          offline={!online}
          testID="city-report-watch"
        />
      </React.Suspense>,
    );
  }

  if (report === undefined) {
    if (active.isError) {
      const blocked = active.error instanceof CityReportNotAllowedError;
      return shell(
        <ReportNote
          theme={theme}
          copy={
            blocked
              ? { title: "Your role can't open this report", body: "Ask someone who manages this brand to give you access." }
              : { title: "We could not load your City report", body: "Check your connection, then try again." }
          }
          testID="city-report-error"
        >
          {blocked ? null : (
            <ReportButton theme={theme} palette={palette} label="Try again" busy={active.isFetching} onPress={() => void active.refetch()} testID="city-report-retry" />
          )}
        </ReportNote>,
      );
    }
    if (!online) {
      return shell(
        <ReportNote theme={theme} copy={{ title: "You are offline", body: "Connect to load your City report." }} testID="city-report-offline-empty" />,
      );
    }
    return shell(<LoadingBlock />);
  }

  if (report.state === "off" || report.state === "online") {
    return shell(
      <ReportNote
        theme={theme}
        copy={
          report.state === "online"
            ? { title: "No City report for online events", body: "An online event has no city to look around." }
            : { title: "City report is not available right now", body: null }
        }
        testID="city-report-unavailable"
      />,
    );
  }
  if (report.state === "no_location") {
    return shell(
      <ReportNote theme={theme} copy={{ title: "Add a location to see your city", body: null }} testID="city-report-no-location">
        {onAddLocation === undefined ? null : (
          <ReportButton theme={theme} palette={palette} label="Add location" onPress={onAddLocation} testID="city-report-add-location" />
        )}
      </ReportNote>,
    );
  }
  if (date === null) {
    return shell(
      <ReportNote theme={theme} copy={datelessCopy(report) ?? { title: "No upcoming dates to check", body: null }} testID="city-report-no-dates" />,
    );
  }

  const offline = online ? null : offlineNote(report);
  const notesFor = (headline: CityReportCopy): React.ReactNode =>
    [...(offline === null ? [] : [offline]), ...reportNotes(report, headline)].map((copy) => (
      <ReportNote key={copy.title} theme={theme} copy={copy} />
    ));

  if (!venue && view === "dates" && report.state !== "first_scan") {
    const rows = summariseDates(report, report.self);
    const quiet = datesToPromote(rows);
    const first = datesHeadline(rows);
    return shell(
      <>
        <Headline
          theme={theme}
          context={
            comparing
              ? `Other dates${report.city === null ? "" : ` in ${report.city}`}`
              : `Your next ${rows.length === 1 ? "date" : `${rows.length} dates`}${report.city === null ? "" : ` in ${report.city}`}`
          }
          copy={{ title: first, body: null }}
        />
        {notesFor({ title: first, body: null })}
        <ReportCard theme={theme} testID="city-report-dates">
          {rows.map((row, index) => (
            <Pressable
              key={row.date.date}
              onPress={() => choose(row.date.date)}
              accessibilityRole="button"
              accessibilityLabel={`${shortDate(row.date.date)}. ${dateRowLine(row)}`}
              accessibilityHint="Opens this date"
              style={({ pressed }) => [
                styles.dateRow,
                index === rows.length - 1 ? null : { borderBottomWidth: 1, borderBottomColor: theme.line },
                pressed ? styles.pressed : null,
              ]}
              testID={`city-report-date-${row.date.date}`}
            >
              <View style={styles.grow}>
                <Text style={[styles.strong, { color: theme.text1 }]}>{shortDate(row.date.date)}</Text>
                <View style={[styles.track, styles.dateTrack, { backgroundColor: palette.track }]}>
                  <View
                    style={[
                      styles.dateBar,
                      { width: `${Math.round(row.share * 100)}%`, backgroundColor: row.share === 1 && row.items.length > 1 ? palette.barBig : palette.barOther },
                    ]}
                  />
                </View>
                <Text style={[styles.body, { color: theme.text2 }]}>{dateRowLine(row)}</Text>
              </View>
              <Icon name="chevR" size={18} color={theme.text3} />
            </Pressable>
          ))}
        </ReportCard>
        {!comparing && quiet.length > 0 && report.state !== "over" ? (
          <ReportCard theme={theme} title="Worth doing">
            <Text style={[styles.body, { color: theme.text1 }]}>{promoteDatesLine(quiet)}</Text>
            {onPromote === undefined ? null : (
              <ReportButton theme={theme} palette={palette} kind="primary" label="Promote a date" onPress={onPromote} testID="city-report-promote" />
            )}
          </ReportCard>
        ) : null}
        <Text style={[styles.caption, { color: theme.text2 }]}>
          New events keep being announced, so later dates may fill up.
        </Text>
      </>,
    );
  }

  const self = report.self;
  const start = date.startTime ?? self?.startTime ?? null;
  const part = partFor(start);
  const headline = venue ? venueDayHeadline(report, date, Date.now()) : nightHeadline(report, date, self, Date.now());
  const options = filterOptions(date, self, part);
  const option = options.find((entry) => entry.key === filter) ?? options[0];
  const openItem = date.events.find((item) => item.key === openKey) ?? null;
  const sideItem = openItem ?? option.items[0] ?? null;
  const onItem = (item: CityReportItem): void => setOpenKey(item.key);
  const closed = report.state === "over";
  const first = report.state === "first_scan";
  const where = report.city === null ? "" : ` in ${report.city}`;
  const checked = first ? "" : `. ${dateCheckedLine(report, date, Date.now())}`;
  const context = `${self !== null && isWideDesktop && self.title !== "" ? `${self.title}, ` : ""}${shortDate(date.date)}${where}${checked}`;
  const canHide = reportId === null || closed ? undefined : (item: CityReportItem): void => change([item.key], true);

  const advice = venue ? lateTablesAdvice(date) : openLaterAdvice(date, start);
  const canCompare = !venue && !isWideDesktop && countedItems(date, part).length > 0;
  const moves =
    closed || first || (advice === null && !canCompare) ? null : (
      <ReportCard theme={theme} title="Worth doing" testID="city-report-moves">
        {advice === null ? null : (
          <Move theme={theme} text={advice}>
            {onEditTime === undefined ? null : (
              <ReportButton
                theme={theme}
                palette={palette}
                compact
                label={venue ? "Set hours" : "Edit time"}
                onPress={onEditTime}
                testID="city-report-edit-time"
              />
            )}
          </Move>
        )}
        {canCompare ? (
          <Move theme={theme} text="See if another date is quieter.">
            <ReportButton
              theme={theme}
              palette={palette}
              compact
              label="Compare"
              accessibilityLabel="Compare with other dates"
              onPress={() => {
                setComparing(report.dates.length === 1 || comparing);
                setView("dates");
              }}
              testID="city-report-compare"
            />
          </Move>
        ) : null}
      </ReportCard>
    );

  const fresh = closed || first ? [] : date.events.filter((item) => item.newThisWeek && item.confidence !== "needs_check" && !item.yours).sort(listOrder).slice(0, 3);
  const newCard =
    fresh.length === 0 ? null : (
      <ReportCard theme={theme} title="New this week" testID="city-report-new">
        {fresh.map((item) => (
          <Pressable
            key={item.key}
            onPress={() => onItem(item)}
            accessibilityRole="button"
            accessibilityLabel={`${item.title}${item.venue === null ? "" : ` at ${item.venue}`}. Open its details`}
            style={({ pressed }) => [styles.newRow, pressed ? styles.pressed : null]}
          >
            <View style={styles.grow}>
              <Text style={[styles.body, { color: theme.text1 }]}>
                {`${item.title}${item.venue === null ? "" : ` at ${item.venue}`}${item.startTime === null ? "" : `, ${shortTime(item.startTime)}`}`}
              </Text>
              {item.firstSeenAt === null ? null : (
                <Text style={[styles.body, { color: theme.text2 }]}>
                  {`First seen on ${weekdayName(zonedMoment(item.firstSeenAt, report.timezone).date)}`}
                </Text>
              )}
            </View>
            <Icon name="chevR" size={18} color={theme.text3} />
          </Pressable>
        ))}
      </ReportCard>
    );

  const evidence = (
    <View>
      <View style={styles.chips} accessibilityLabel="Filter events">
        {options.map((entry) => (
          <Chip
            key={entry.key}
            theme={theme}
            palette={palette}
            label={`${entry.label} ${entry.items.length}`}
            selected={entry.key === option.key}
            onPress={() => setFilter(entry.key)}
          />
        ))}
      </View>
      {option.items.length === 0 ? (
        <Text style={[styles.body, styles.emptyGroup, { color: theme.text2 }]}>Nothing found in this group.</Text>
      ) : (
        option.items.map((item, index) => (
          <ItemRow
            key={item.key}
            theme={theme}
            palette={palette}
            item={item}
            self={self}
            city={report.city}
            selected={isWideDesktop && sideItem?.key === item.key}
            last={index === option.items.length - 1}
            onPress={onItem}
          />
        ))
      )}
      {report.hidden.length === 0 ? null : (
        <ReportButton
          theme={theme}
          palette={palette}
          label={`Bring back ${plural(report.hidden.length, "hidden event")}`}
          busy={hide.isPending}
          onPress={() => change(report.hidden.map((item) => item.key), false)}
          testID="city-report-bring-back"
        />
      )}
    </View>
  );

  const head = <Headline theme={theme} context={context} copy={headline} big={isWideDesktop} />;
  const timeline = venue ? null : (
    <Timeline theme={theme} palette={palette} date={date} start={start} onItem={onItem} />
  );
  const strip = venue ? (
    <WeekStrip theme={theme} palette={palette} report={report} selected={date.date} onPick={choose} />
  ) : null;
  const quietVenueDay = venue && countedItems(date, "evening").length === 0 && !date.events.some((i) => !i.daytime);
  const daytime = date.events.filter((item) => item.daytime).sort(listOrder);

  const eventSheet = isWideDesktop ? null : (
    <CityReportEventSheet
      theme={theme}
      palette={palette}
      visible={openItem !== null}
      onClose={() => setOpenKey(null)}
      item={openItem}
      date={date}
      self={self}
      city={report.city}
      hiding={hide.isPending}
      onHide={canHide}
    />
  );

  if (first) {
    const mingla = [...date.events].sort(listOrder);
    return shell(
      <>
        {strip}
        {head}
        {notesFor(headline)}
        {mingla.length === 0 ? null : (
          <View>
            <Text style={[styles.strong, { color: theme.text1 }]} accessibilityRole="header">
              {part === "evening" ? "On Mingla that night" : "On Mingla that day"}
            </Text>
            {mingla.map((item, index) => (
              <ItemRow key={item.key} theme={theme} palette={palette} item={item} self={self} city={report.city} last={index === mingla.length - 1} onPress={onItem} />
            ))}
          </View>
        )}
        <CheckingCard theme={theme} title="Checking other sites" />
        {isWideDesktop && openItem !== null ? (
          <ReportCard theme={theme}>
            <CityReportEventDetail theme={theme} palette={palette} item={openItem} date={date} self={self} city={report.city} hiding={hide.isPending} onHide={canHide} />
          </ReportCard>
        ) : null}
        {eventSheet}
      </>,
    );
  }

  const list =
    date.events.length === 0 && report.hidden.length === 0 ? null : quietVenueDay ? (
      <>
        {daytime.length === 0 ? null : (
          <ReportCard theme={theme} title="In the daytime">
            {daytime.map((item, index) => (
              <ItemRow key={item.key} theme={theme} palette={palette} item={item} self={self} city={report.city} last={index === daytime.length - 1} onPress={onItem} />
            ))}
          </ReportCard>
        )}
      </>
    ) : (
      evidence
    );
  const checking = date.coverage === "checking" ? <CheckingCard theme={theme} title="Checking other sites" /> : null;

  if (isWideDesktop) {
    return shell(
      <DesktopColumns
        main={
          <View style={styles.stack}>
            {strip}
            {head}
            {notesFor(headline)}
            {timeline}
            {checking}
            {newCard}
            {list}
          </View>
        }
        aside={
          <View style={styles.stack}>
            {moves}
            {!venue && report.dates.length > 1 ? (
              <ReportButton theme={theme} palette={palette} label="Compare your dates" onPress={() => setView("dates")} />
            ) : null}
            {sideItem === null ? null : (
              <ReportCard theme={theme} testID="city-report-side-item">
                <CityReportEventDetail theme={theme} palette={palette} item={sideItem} date={date} self={self} city={report.city} hiding={hide.isPending} onHide={canHide} />
              </ReportCard>
            )}
            <ReportCard theme={theme} title="What we checked" testID="city-report-side-sources">
              <SourceRows theme={theme} sources={report.sources} several={report.dates.length > 1} />
              <Text style={[styles.caption, { color: theme.text2 }]}>{PRIVATE_NOTE}</Text>
            </ReportCard>
          </View>
        }
      />,
    );
  }

  return shell(
    <>
      {strip}
      {head}
      {notesFor(headline)}
      {timeline}
      {checking}
      {moves}
      {newCard}
      {list}
      <ReportButton theme={theme} palette={palette} label="See what we checked" onPress={() => setSourcesOpen(true)} testID="city-report-sources" />
      {eventSheet}
      <CityReportSourcesSheet
        theme={theme}
        palette={palette}
        visible={sourcesOpen}
        onClose={() => setSourcesOpen(false)}
        report={report}
        venue={venue}
      />
    </>,
  );
};

const Headline: React.FC<{ theme: HostTheme; context: string; copy: CityReportCopy; big?: boolean }> = ({
  theme,
  context,
  copy,
  big = false,
}) => (
  <View style={styles.headline}>
    <Text style={[styles.body, { color: theme.text2 }]}>{context}</Text>
    <Text style={[big ? styles.titleBig : styles.title, { color: theme.text1 }]} accessibilityRole="header" testID="city-report-headline">
      {copy.title}
    </Text>
    {copy.body === null ? null : <Text style={[styles.body, { color: theme.text2 }]}>{copy.body}</Text>}
  </View>
);

const Move: React.FC<{ theme: HostTheme; text: string; children?: React.ReactNode }> = ({ theme, text, children }) => (
  <View style={styles.move}>
    <Text style={[styles.body, styles.grow, { color: theme.text1 }]}>{text}</Text>
    {children}
  </View>
);

const Chip: React.FC<Styled & { label: string; selected: boolean; onPress: () => void }> = ({
  theme,
  palette,
  label,
  selected,
  onPress,
}) => (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={{ selected }}
    aria-pressed={selected}
    style={({ pressed }) => [
      styles.chip,
      selected
        ? { backgroundColor: palette.chipOnFill, borderColor: palette.chipOnFill }
        : { borderColor: theme.secondaryBorder },
      pressed ? styles.pressed : null,
    ]}
  >
    <Text style={[styles.chipText, { color: selected ? palette.chipOnText : theme.text1 }]}>{label}</Text>
  </Pressable>
);

/** A bar that fades out, because the page we found lists no end time. */
const FadeBar: React.FC<{ id: string; fill: string }> = ({ id, fill }) => (
  <Svg width="100%" height={8} viewBox="0 0 100 8" preserveAspectRatio="none">
    <Defs>
      <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
        <Stop offset="0.35" stopColor={fill} stopOpacity={1} />
        <Stop offset="1" stopColor={fill} stopOpacity={0} />
      </LinearGradient>
    </Defs>
    <Rect x="0" y="0" width="100" height="8" fill={`url(#${id})`} />
  </Svg>
);

const Timeline: React.FC<
  Styled & { date: CityReportDate; start: string | null; onItem: (item: CityReportItem) => void }
> = ({ theme, palette, date, start, onItem }) => {
  const scope = React.useId().replace(/:/g, "");
  const part = partFor(start);
  const timed = countedItems(date, part).filter((item) => item.startTime !== null);
  const items = timelineItems(timed);
  if (items.length === 0) return null;
  const [from, middle, to] = axisLabels(part);
  return (
    <ReportCard theme={theme} title={part === "evening" ? "The night, hour by hour" : "The day, hour by hour"} testID="city-report-timeline">
      {start === null ? null : (
        <View style={styles.bar} accessible accessibilityLabel={`You start at ${fullTime(start)}`}>
          <View style={styles.barText}>
            <Text style={[styles.barName, { color: theme.text1 }]}>You</Text>
            <Text style={[styles.body, { color: theme.text2 }]}>{fullTime(start)}</Text>
          </View>
          <View style={[styles.track, { backgroundColor: palette.track }]}>
            <View style={[styles.youBar, { left: `${windowPosition(start, part) * 100}%`, backgroundColor: palette.barYou }]} />
          </View>
        </View>
      )}
      {items.map((item, index) => (
        <Pressable
          key={item.key}
          onPress={() => onItem(item)}
          accessibilityRole="button"
          accessibilityLabel={`${item.title}, starts at ${itemTime(item)}`}
          style={({ pressed }) => [styles.bar, pressed ? styles.pressed : null]}
        >
          <View style={styles.barText}>
            <Text style={[styles.barName, { color: theme.text1 }]}>{item.title}</Text>
            <Text style={[styles.body, { color: theme.text2 }]}>{itemTime(item)}</Text>
          </View>
          <View style={[styles.track, { backgroundColor: palette.track }]}>
            <View style={[styles.eventBar, { left: `${Math.min(0.96, windowPosition(item.startTime ?? "18:00", part)) * 100}%` }]}>
              <FadeBar id={`${scope}b${index}`} fill={isBigDraw(item) ? palette.barBig : palette.barOther} />
            </View>
          </View>
        </Pressable>
      ))}
      <View style={styles.axis} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {[from, middle, to].map((label) => (
          <Text key={label} style={[styles.caption, { color: theme.text2 }]}>
            {label}
          </Text>
        ))}
      </View>
      <Text style={[styles.caption, { color: theme.text2 }]}>
        {timed.length > items.length
          ? `Showing ${items.length} of ${timed.length}. The rest are in the list. Bars fade where no end time is listed.`
          : "Bars fade where no end time is listed."}
      </Text>
    </ReportCard>
  );
};

const WeekStrip: React.FC<
  Styled & { report: CityReport; selected: string; onPick: (date: string) => void }
> = ({ theme, palette, report, selected, onPick }) => (
  <View style={styles.week} accessibilityLabel="Day">
    {report.dates.map((date) => {
      const items = countedItems(date, "evening");
      const on = date.date === selected;
      const busy = items.length > 3 || items.some(isBigDraw);
      return (
        <Pressable
          key={date.date}
          onPress={() => onPick(date.date)}
          accessibilityRole="button"
          accessibilityLabel={`${shortDate(date.date)}, ${plural(items.length, "evening event")}`}
          accessibilityState={{ selected: on }}
          style={({ pressed }) => [
            styles.day,
            { backgroundColor: on ? palette.chipOnFill : theme.field },
            pressed ? styles.pressed : null,
          ]}
          testID={`city-report-day-${date.date}`}
        >
          <Text style={[styles.dayName, { color: on ? palette.chipOnText : theme.text2 }]}>
            {weekdayName(date.date).slice(0, 3)}
          </Text>
          <Text style={[styles.strong, { color: on ? palette.chipOnText : theme.text1 }]}>
            {String(Number(date.date.slice(8)))}
          </Text>
          <View style={[styles.dayMark, busy ? styles.dayMarkBusy : null, { backgroundColor: busy ? palette.barBig : palette.barOther }]} />
        </Pressable>
      );
    })}
  </View>
);

const CheckingCard: React.FC<{ theme: HostTheme; title: string }> = ({ theme, title }) => (
  <ReportCard theme={theme} title={title} testID="city-report-checking">
    <Skeleton height={14} radius="xs" />
    <Skeleton height={14} radius="xs" />
    <Skeleton height={14} width="70%" radius="xs" />
  </ReportCard>
);

const LoadingBlock: React.FC = () => (
  <View style={styles.stack} accessibilityLabel="Loading City report" accessibilityLiveRegion="polite" testID="city-report-loading">
    <Skeleton height={20} width="60%" />
    <Skeleton height={56} />
    <Skeleton height={180} />
  </View>
);

const styles = StyleSheet.create({
  host: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: space[1], paddingHorizontal: space[2], minHeight: 52 },
  back: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  headerText: { ...type.h2 },
  scroll: { paddingHorizontal: space[4], paddingTop: space[2], paddingBottom: space[10], gap: space[4] },
  scrollWide: { paddingHorizontal: space[6], width: "100%", maxWidth: 1200, alignSelf: "center" },
  stack: { gap: space[4] },
  headline: { gap: 6 },
  title: { ...type.h1, fontWeight: "700" },
  titleBig: { ...type.title },
  body: { ...type.small },
  caption: { ...type.caption, fontWeight: "400" },
  strong: { ...type.row },
  grow: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.7 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  chip: { minHeight: 44, borderRadius: radius.full, borderWidth: 1, paddingHorizontal: 14, alignItems: "center", justifyContent: "center" },
  chipText: { ...type.small, fontWeight: "500" },
  emptyGroup: { paddingVertical: space[5] },
  move: { flexDirection: "row", alignItems: "center", gap: space[3] },
  newRow: { flexDirection: "row", alignItems: "center", gap: space[3], minHeight: 44 },
  dateRow: { flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[3] },
  dateTrack: { marginVertical: space[2] },
  dateBar: { height: 8, borderRadius: radius.full },
  track: { height: 8, borderRadius: radius.full, overflow: "hidden" },
  bar: { minHeight: 44, justifyContent: "center", gap: 6, paddingVertical: 6 },
  barText: { flexDirection: "row", justifyContent: "space-between", gap: space[3] },
  barName: { ...type.small, fontWeight: "600", flex: 1, minWidth: 0 },
  youBar: { position: "absolute", top: 0, bottom: 0, right: 0, borderRadius: radius.full },
  eventBar: { position: "absolute", top: 0, bottom: 0, width: "42%" },
  axis: { flexDirection: "row", justifyContent: "space-between" },
  week: { flexDirection: "row", gap: space[1] },
  day: { flex: 1, minWidth: 0, minHeight: 78, borderRadius: radius.sm, alignItems: "center", justifyContent: "space-between", paddingVertical: space[2] },
  dayName: { ...type.caption },
  dayMark: { width: 22, height: 3, borderRadius: radius.full },
  dayMarkBusy: { height: 9 },
});

export default CityReportScreen;
