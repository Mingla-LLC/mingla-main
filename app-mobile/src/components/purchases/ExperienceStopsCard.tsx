/**
 * issue #3281 3d/3e — the experience ticket's "Your stops" card (design §8–9).
 *
 * Read lazily on the ticket screen from `pg_my_experience_stops` (the buyer,
 * or the holder of a received ticket — Seth's Q4). Per stop:
 *   Show address / Share after booking → street + "Open in maps"
 *   I'll send it, not sent, > 24 h     → "Your host will send the meeting point"
 *   I'll send it, not sent, ≤ 24 h     → the approved warning + "Message {Brand}"
 *   sent                               → "Meeting point", the host's text
 *                                        (selectable; links and numbers tappable), "Sent {date}"
 * The one meeting point shows on the first "I'll send it" stop (accepted design call).
 * Loading → skeleton rows; error → "Couldn't load your stops. Try again." + retry.
 *
 * "Message {Brand}" never dead-ends (spec §7), first that applies: the brand
 * takes messages → the message sheet with this booking picked; its email →
 * the mail app; its phone → the dialler; none → Mingla support.
 */
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
// DEEP specifiers: suites mock the offering barrel.
import { resolveTheme } from "@mingla/offering-rendering/themeResolver";
import {
  EXPERIENCE_HOST_SENDS_MEETING_POINT,
  stopLabelForIndex,
} from "@mingla/offering-rendering/experienceStopAddress";
import {
  EXPERIENCE_MEETING_POINT_NOT_SENT,
  bookedStopView,
  meetingPointContactPath,
  meetingPointMailto,
  meetingPointTel,
  type BookedExperienceStop,
  type BookedExperienceStops,
} from "@mingla/offering-rendering/experienceBookedStops";

import { purchaseKeys } from "../../hooks/queryKeys";
import { useBrandIdentity } from "../../hooks/useBrandEnquiries";
import {
  fetchBrandContactChannels,
  fetchMyExperienceStops,
} from "../../services/purchasesService";
import { useOpenInMaps } from "../../hooks/useOpenInMaps";
import { useExplorerBrandMessage } from "../brandEnquiry/useExplorerBrandMessage";
// #4261 — links open through Mingla: web pages in the in-app browser,
// tel: / mailto: to the system (a failure toasts).
import { useOpenInMingla } from "../InAppBrowserProvider";
import { MeetingPointSupportSheet } from "./MeetingPointSupportSheet";
import { toastManager } from "../ui/Toast";

export interface ExperienceStopsCardProps {
  userId: string;
  orderId: string;
  eventId: string;
  brandId: string | null;
  brandSlug: string | null;
  brandName: string;
  experienceTitle: string;
  timezone: string;
  /** "Island Day Out, Sat 14 Dec, 11:00 · ORD-…" for the support step. */
  bookingLine: string;
}

const LINK_RE = /(https?:\/\/[^\s]+|\+?\d[\d\s().-]{6,}\d)/g;

/** The host's words with links and phone numbers tappable (plain text otherwise). */
export const meetingPointSegments = (
  text: string,
): Array<{ kind: "text" | "url" | "tel"; value: string }> => {
  const out: Array<{ kind: "text" | "url" | "tel"; value: string }> = [];
  let last = 0;
  for (const match of text.matchAll(LINK_RE)) {
    const index = match.index ?? 0;
    if (index > last) out.push({ kind: "text", value: text.slice(last, index) });
    const value = match[0];
    out.push({ kind: value.startsWith("http") ? "url" : "tel", value });
    last = index + value.length;
  }
  if (last < text.length) out.push({ kind: "text", value: text.slice(last) });
  return out;
};

const formatInZone = (
  iso: string | null,
  timeZone: string,
  shape: Intl.DateTimeFormatOptions,
): string | null => {
  if (iso === null) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(undefined, { ...shape, timeZone }).format(d);
  } catch {
    return new Intl.DateTimeFormat(undefined, { ...shape, timeZone: "UTC" }).format(d);
  }
};

export function ExperienceStopsCard(props: ExperienceStopsCardProps): React.ReactElement | null {
  const { t } = useTranslation("purchases");
  const stops = useQuery<BookedExperienceStops>({
    queryKey: purchaseKeys.experienceStops(props.userId, props.orderId),
    queryFn: () => fetchMyExperienceStops(props.orderId),
    staleTime: 60_000,
  });

  if (stops.isPending) {
    return (
      <View style={styles.card} testID="experience-stops-loading" accessibilityRole="progressbar">
        <Text style={styles.heading}>{t("ticket.stops.title")}</Text>
        {[0, 1, 2].map((i) => (
          <View key={i} style={styles.stop}>
            <View style={[styles.dot, styles.skel]} />
            <View style={styles.stopBody}>
              <View style={[styles.skel, styles.skelShort]} />
              <View style={[styles.skel, styles.skelLong]} />
            </View>
          </View>
        ))}
      </View>
    );
  }

  if (stops.isError || stops.data === undefined) {
    return (
      <View style={styles.card} testID="experience-stops-error">
        <Text style={styles.heading}>{t("ticket.stops.title")}</Text>
        <Text style={styles.body}>{t("ticket.stops.loadError")}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void stops.refetch();
          }}
          style={({ pressed }) => [styles.ghostBtn, pressed && styles.pressed]}
          testID="experience-stops-retry"
        >
          <Text style={styles.ghostBtnText}>{t("ticket.stops.retry")}</Text>
        </Pressable>
      </View>
    );
  }

  const booked = stops.data;
  if (booked.stops.length === 0) return null;
  return (
    <View style={styles.card} testID="experience-stops-card">
      <Text style={styles.heading}>{t("ticket.stops.title")}</Text>
      {booked.stops.map((stop, index) => (
        <StopRow
          key={stop.id}
          booked={booked}
          stop={stop}
          index={index}
          total={booked.stops.length}
          card={props}
        />
      ))}
    </View>
  );
}

function StopRow({
  booked,
  stop,
  index,
  total,
  card,
}: {
  booked: BookedExperienceStops;
  stop: BookedExperienceStop;
  index: number;
  total: number;
  card: ExperienceStopsCardProps;
}): React.ReactElement {
  const { t } = useTranslation("purchases");
  const openInMingla = useOpenInMingla();
  // #4969 (item 9) — "Open in maps" asks Apple Maps or Google Maps on iPhone
  // (it always opened Apple Maps); Android keeps the OS chooser.
  const openInMaps = useOpenInMaps();
  const view = bookedStopView(booked, stop);
  const name = stop.placeName ?? `Stop ${index + 1}`;
  const startLabel = formatInZone(
    booked.bookedStartAt,
    card.timezone,
    { hour: "numeric", minute: "2-digit" },
  );
  return (
    <View style={styles.stop} testID={`experience-stop-${index + 1}`}>
      <View style={styles.dot}>
        <Text style={styles.dotText}>{index + 1}</Text>
      </View>
      <View style={styles.stopBody}>
        <Text style={styles.label}>
          {index === 0 && startLabel !== null
            ? `${stopLabelForIndex(index, total)} · ${startLabel}`
            : stopLabelForIndex(index, total)}
        </Text>
        <Text style={styles.name}>{name}</Text>
        {view === "street" ? (
          <>
            {stop.address !== null ? (
              <Text style={styles.street} selectable>
                {stop.address}
              </Text>
            ) : stop.areaLine !== null ? (
              <Text style={styles.body}>{stop.areaLine}</Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t("ticket.stops.openInMaps")}: ${name}`}
              onPress={() => {
                openInMaps(
                  {
                    label: stop.address ?? name,
                    geo: stop.lat !== null && stop.lng !== null ? { lat: stop.lat, lng: stop.lng } : null,
                  },
                  { onUnavailable: () => toastManager.error(t("ticket.stops.contactFailed"), 3000) },
                );
              }}
              style={({ pressed }) => [styles.mapsBtn, pressed && styles.pressed]}
              testID={`experience-stop-${index + 1}-maps`}
            >
              <Text style={styles.mapsBtnText}>{t("ticket.stops.openInMaps")}</Text>
            </Pressable>
          </>
        ) : (
          <>
            {stop.areaLine !== null ? <Text style={styles.body}>{stop.areaLine}</Text> : null}
            {view === "calm" ? (
              <Text style={styles.calm} testID="experience-stop-calm">
                {EXPERIENCE_HOST_SENDS_MEETING_POINT}
              </Text>
            ) : null}
            {view === "due" ? (
              <>
                <Text style={styles.warn} testID="experience-stop-due">
                  {EXPERIENCE_MEETING_POINT_NOT_SENT}
                </Text>
                <MessageBrandButton card={card} bookedStartAt={booked.bookedStartAt} />
              </>
            ) : null}
            {view === "sent" && booked.meetingPoint.text !== null ? (
              <View style={styles.mpBox} testID="experience-stop-sent">
                <Text style={styles.mpHeading}>{t("ticket.stops.meetingPoint")}</Text>
                <Text style={styles.mpText} selectable>
                  {meetingPointSegments(booked.meetingPoint.text).map((part, i) =>
                    part.kind === "text" ? (
                      part.value
                    ) : (
                      <Text
                        key={`${part.kind}-${i}`}
                        style={styles.mpLink}
                        accessibilityRole="link"
                        onPress={() => {
                          const url =
                            part.kind === "url" ? part.value : meetingPointTel(part.value);
                          if (url === null) return;
                          openInMingla.open(url);
                        }}
                      >
                        {part.value}
                      </Text>
                    ),
                  )}
                </Text>
                {booked.meetingPoint.sentAt !== null ? (
                  <Text style={styles.meta}>
                    {t("ticket.stops.sentOn", {
                      date:
                        formatInZone(booked.meetingPoint.sentAt, card.timezone, {
                          weekday: "short",
                          day: "numeric",
                          month: "short",
                          hour: "numeric",
                          minute: "2-digit",
                        }) ?? "",
                    })}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </>
        )}
      </View>
    </View>
  );
}

function MessageBrandButton({
  card,
  bookedStartAt,
}: {
  card: ExperienceStopsCardProps;
  bookedStartAt: string | null;
}): React.ReactElement {
  const { t } = useTranslation("purchases");
  const router = useRouter();
  // Both reads start when this "due" state shows, so the tap itself never waits.
  const identity = useBrandIdentity({ brandId: card.brandId, brandSlug: card.brandSlug }, true);
  const channels = useQuery({
    queryKey: purchaseKeys.brandChannels(card.userId, card.brandId ?? ""),
    queryFn: () => fetchBrandContactChannels(card.brandId ?? ""),
    enabled: card.brandId !== null,
    staleTime: 10 * 60_000,
  });
  const brand = useMemo(
    () =>
      identity.data === null || identity.data === undefined
        ? null
        : {
            id: identity.data.id,
            name: identity.data.name,
            slug: identity.data.slug,
            theme: resolveTheme(identity.data.theme, null),
          },
    [identity.data],
  );
  const message = useExplorerBrandMessage({ brand, entry: "offering" });
  const openInMingla = useOpenInMingla();
  const brandName = card.brandName.trim().length > 0 ? card.brandName : t("ticket.stops.yourHost");
  const dayLabel = formatInZone(bookedStartAt, card.timezone, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const subject =
    dayLabel !== null
      ? t("ticket.stops.contactSubject", { title: card.experienceTitle, date: dayLabel })
      : t("ticket.stops.contactSubjectNoDate", { title: card.experienceTitle });

  // Design §9: the last step is the drawn "Get help with this booking" sheet,
  // not a system dialog. Its button opens Mingla support for this booking.
  const [supportOpen, setSupportOpen] = useState(false);
  const openSupport = useCallback((): void => {
    setSupportOpen(true);
  }, []);
  const closeSupport = useCallback((): void => {
    setSupportOpen(false);
  }, []);
  const contactSupport = useCallback((): void => {
    setSupportOpen(false);
    router.push("/support/new?from=experience_meeting_point" as never);
  }, [router]);

  const onPress = useCallback((): void => {
    const path = meetingPointContactPath({
      takesMessages: message.available && brand !== null,
      email: channels.data?.email,
      phone: channels.data?.phone,
    });
    if (path === "enquiry") {
      message.open({
        contextKind: "offering",
        contextId: card.eventId,
        offering: {
          id: card.eventId,
          title: card.experienceTitle,
          kind: "experience",
          startsAt: bookedStartAt,
          when: "upcoming",
        },
      });
      return;
    }
    const url =
      path === "email" && channels.data?.email
        ? meetingPointMailto(channels.data.email, subject)
        : path === "phone" && channels.data?.phone
          ? meetingPointTel(channels.data.phone)
          : null;
    if (url === null) {
      openSupport();
      return;
    }
    openInMingla.open(url);
  }, [bookedStartAt, brand, card.eventId, card.experienceTitle, channels.data, message, openInMingla, openSupport, subject]);

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("ticket.stops.messageBrand", { brand: brandName })}
        onPress={onPress}
        style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
        testID="experience-stops-message-brand"
      >
        <Text style={styles.primaryBtnText}>
          {t("ticket.stops.messageBrand", { brand: brandName })}
        </Text>
      </Pressable>
      {message.overlays}
      <MeetingPointSupportSheet
        visible={supportOpen}
        brandName={brandName}
        bookingLine={card.bookingLine}
        onClose={closeSupport}
        onContactSupport={contactSupport}
      />
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 22,
    backgroundColor: "#171a20",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
    padding: 18,
    marginTop: 18,
    gap: 14,
  },
  heading: { color: "#ffffff", fontSize: 17, fontWeight: "800" },
  stop: { flexDirection: "row", gap: 12 },
  dot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.10)",
    alignItems: "center",
    justifyContent: "center",
  },
  dotText: { color: "#ffffff", fontSize: 12, fontWeight: "800" },
  stopBody: { flex: 1, gap: 4 },
  label: { color: "rgba(255,255,255,0.55)", fontSize: 11, fontWeight: "800", letterSpacing: 1 },
  name: { color: "#ffffff", fontSize: 15, fontWeight: "700" },
  street: { color: "rgba(255,255,255,0.82)", fontSize: 14, lineHeight: 20 },
  body: { color: "rgba(255,255,255,0.72)", fontSize: 14, lineHeight: 20 },
  calm: { color: "rgba(255,255,255,0.6)", fontSize: 13, lineHeight: 19 },
  warn: { color: "#fcd34d", fontSize: 14, lineHeight: 20, fontWeight: "700" },
  mapsBtn: {
    alignSelf: "flex-start",
    marginTop: 6,
    borderRadius: 999,
    backgroundColor: "#eb7825",
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 36,
    justifyContent: "center",
  },
  mapsBtnText: { color: "#ffffff", fontSize: 12, fontWeight: "800" },
  mpBox: {
    marginTop: 6,
    borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.06)",
    padding: 12,
    gap: 6,
  },
  mpHeading: { color: "#ffffff", fontSize: 13, fontWeight: "800" },
  mpText: { color: "#ffffff", fontSize: 14, lineHeight: 21 },
  mpLink: { color: "#ffffff", textDecorationLine: "underline", fontWeight: "700" },
  meta: { color: "rgba(255,255,255,0.55)", fontSize: 12 },
  primaryBtn: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 46,
    borderRadius: 14,
    backgroundColor: "#eb7825",
    paddingHorizontal: 16,
  },
  primaryBtnText: { color: "#ffffff", fontSize: 14, fontWeight: "800" },
  ghostBtn: {
    alignSelf: "flex-start",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.2)",
  },
  ghostBtnText: { color: "#ffffff", fontSize: 14, fontWeight: "800" },
  pressed: { opacity: 0.75 },
  skel: { backgroundColor: "rgba(255,255,255,0.08)", borderRadius: 8 },
  skelShort: { height: 10, width: 60 },
  skelLong: { height: 14, width: "70%" },
});

export default ExperienceStopsCard;
