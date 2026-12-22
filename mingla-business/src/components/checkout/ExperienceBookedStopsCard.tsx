/**
 * issue #3281 3d/3e — buyer web confirmation "Your stops" (design §10).
 *
 * Read from the confirmation itself (`experienceStops`, which the server built
 * after its possession proof), so it works for a guest who never installs the
 * app. Per stop:
 *   Show address / Share after booking → street + "Open in maps"
 *   I'll send it, not sent, > 24 h     → "Your host will send the meeting point"
 *   I'll send it, not sent, ≤ 24 h     → the approved warning + "Message {Brand}"
 *   sent                               → "Meeting point", the host's text, "Sent {date}"
 * Loading → skeleton rows; could not read → "Couldn't load your stops. Try again."
 *
 * Contact path, never a dead tap (spec §7): the brand takes messages → the
 * web message sheet (it collects the guest's contact itself); else the brand's
 * email; else its phone; else Mingla support by email.
 *
 * Anonymous-tolerant: buyer web routes never call useAuth.
 */
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Platform } from "react-native";
import type { ResolvedTheme } from "@mingla/offering-rendering";
import { mapsChoicesFor } from "@mingla/offering-rendering/VenueMapsActions";
import { useOpenInMaps } from "../../hooks/useOpenInMaps";
import {
  EXPERIENCE_HOST_SENDS_MEETING_POINT,
  stopLabelForIndex,
} from "@mingla/offering-rendering/experienceStopAddress";
import {
  EXPERIENCE_MEETING_POINT_NOT_SENT,
  bookedStopView,
  meetingPointContactPath,
  meetingPointContactSubject,
  meetingPointMailto,
  meetingPointTel,
  parseBookedExperienceStops,
  type BookedExperienceStops,
} from "@mingla/offering-rendering/experienceBookedStops";

import { radius as radiusTokens, space } from "../../constants/designSystem";
import { checkoutStyles, color } from "./checkoutTheme";
import { Icon } from "../ui/Icon";
import { useBrandMessage } from "../brandContact/useBrandMessage";
import { openExternalUrl } from "../brandContact/brandContactLinks";
import { supabase } from "../../services/supabase";

export const BOOKED_STOPS_COPY = {
  title: "Your stops",
  openInMaps: "Open in maps",
  meetingPoint: "Meeting point",
  loadError: "Couldn't load your stops. Try again.",
  retry: "Try again",
} as const;

const SUPPORT_EMAIL = "support@usemingla.com";

export interface ExperienceBookedStopsCardProps {
  /** Raw `experienceStops` from the confirmation (undefined on an older server). */
  experienceStops: unknown;
  unavailable: boolean;
  /** Re-reads the confirmation; resolves with the fresh raw value. */
  onReload: () => Promise<{ experienceStops: unknown; unavailable: boolean }>;
  brand: { id: string; name: string; slug: string; theme: ResolvedTheme } | null;
  experienceTitle: string;
  timezone: string | null;
  orderRef: string | null;
}

const sentDateLabel = (iso: string | null, timeZone: string | null): string | null => {
  if (iso === null) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const shape: Intl.DateTimeFormatOptions = {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  };
  try {
    return new Intl.DateTimeFormat(undefined, { ...shape, timeZone: timeZone || "UTC" }).format(d);
  } catch {
    return new Intl.DateTimeFormat(undefined, { ...shape, timeZone: "UTC" }).format(d);
  }
};

const dayLabel = (iso: string | null, timeZone: string | null): string | null => {
  if (iso === null) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const shape: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" };
  try {
    return new Intl.DateTimeFormat(undefined, { ...shape, timeZone: timeZone || "UTC" }).format(d);
  } catch {
    return new Intl.DateTimeFormat(undefined, { ...shape, timeZone: "UTC" }).format(d);
  }
};

export const ExperienceBookedStopsCard: React.FC<ExperienceBookedStopsCardProps> = ({
  experienceStops,
  unavailable,
  onReload,
  brand,
  experienceTitle,
  timezone,
  orderRef,
}) => {
  const [raw, setRaw] = useState<{ value: unknown; unavailable: boolean }>({
    value: experienceStops,
    unavailable,
  });
  const [reloading, setReloading] = useState<boolean>(false);
  const booked = useMemo<BookedExperienceStops | null>(
    () => (raw.unavailable ? null : parseBookedExperienceStops(raw.value)),
    [raw],
  );

  const reload = useCallback(async (): Promise<void> => {
    setReloading(true);
    try {
      const next = await onReload();
      setRaw({ value: next.experienceStops, unavailable: next.unavailable });
    } catch (error) {
      console.warn(
        "[experience-stops] reload failed",
        error instanceof Error ? error.message : String(error),
      );
      setRaw((prev) => ({ ...prev, unavailable: true }));
    } finally {
      setReloading(false);
    }
  }, [onReload]);

  if (reloading) {
    return (
      <View style={styles.card} testID="booked-stops-loading" accessibilityRole="progressbar">
        <Text style={styles.heading}>{BOOKED_STOPS_COPY.title}</Text>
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

  if (booked === null) {
    return (
      <View style={styles.card} testID="booked-stops-error">
        <Text style={styles.heading}>{BOOKED_STOPS_COPY.title}</Text>
        <Text style={styles.body}>{BOOKED_STOPS_COPY.loadError}</Text>
        <Pressable
          onPress={() => {
            void reload();
          }}
          accessibilityRole="button"
          accessibilityLabel={BOOKED_STOPS_COPY.retry}
          style={({ pressed }) => [styles.ghostBtn, pressed && styles.pressed]}
          testID="booked-stops-retry"
        >
          <Text style={styles.ghostBtnText}>{BOOKED_STOPS_COPY.retry}</Text>
        </Pressable>
      </View>
    );
  }

  if (booked.stops.length === 0) return null;

  return (
    <BookedStopsList
      booked={booked}
      brand={brand}
      experienceTitle={experienceTitle}
      timezone={timezone}
      orderRef={orderRef}
    />
  );
};

const BookedStopsList: React.FC<{
  booked: BookedExperienceStops;
  brand: ExperienceBookedStopsCardProps["brand"];
  experienceTitle: string;
  timezone: string | null;
  orderRef: string | null;
}> = ({ booked, brand, experienceTitle, timezone, orderRef }) => {
  return (
    <View style={styles.card} testID="booked-stops-card">
      <Text style={styles.heading}>{BOOKED_STOPS_COPY.title}</Text>
      {booked.stops.map((stop, index) => {
        const view = bookedStopView(booked, stop);
        const name = stop.placeName ?? `Stop ${index + 1}`;
        return (
          <View key={stop.id} style={styles.stop} testID={`booked-stop-${index + 1}`}>
            <View style={styles.dot}>
              <Text style={styles.dotText}>{index + 1}</Text>
            </View>
            <View style={styles.stopBody}>
              <Text style={styles.label}>{stopLabelForIndex(index, booked.stops.length)}</Text>
              <Text style={styles.name}>{name}</Text>
              {view === "street" ? (
                <StreetLines address={stop.address} area={stop.areaLine} lat={stop.lat} lng={stop.lng} name={name} />
              ) : (
                <>
                  {stop.areaLine !== null ? <Text style={styles.body}>{stop.areaLine}</Text> : null}
                  {view === "calm" ? (
                    <Text style={styles.calm} testID="booked-stop-calm">
                      {EXPERIENCE_HOST_SENDS_MEETING_POINT}
                    </Text>
                  ) : null}
                  {view === "due" ? (
                    <>
                      <Text style={styles.warn} testID="booked-stop-due">
                        {EXPERIENCE_MEETING_POINT_NOT_SENT}
                      </Text>
                      <MessageBrandButton
                        brand={brand}
                        experienceTitle={experienceTitle}
                        eventId={booked.eventId}
                        bookedStartAt={booked.bookedStartAt}
                        timezone={timezone}
                        orderRef={orderRef}
                      />
                    </>
                  ) : null}
                  {view === "sent" ? (
                    <View style={styles.mpBox} testID="booked-stop-sent">
                      <Text style={styles.mpHeading}>{BOOKED_STOPS_COPY.meetingPoint}</Text>
                      <Text style={styles.mpText} selectable>
                        {booked.meetingPoint.text}
                      </Text>
                      {sentDateLabel(booked.meetingPoint.sentAt, timezone) !== null ? (
                        <Text style={styles.meta}>
                          {`Sent ${sentDateLabel(booked.meetingPoint.sentAt, timezone) ?? ""}`}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                </>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
};

const StreetLines: React.FC<{
  address: string | null;
  area: string | null;
  lat: number | null;
  lng: number | null;
  name: string;
}> = ({ address, area, lat, lng, name }) => {
  // #4969 (item 9) — through the shared chooser and the app's openMapsTarget
  // (iPhone asks Apple Maps or Google Maps; it always opened Apple Maps).
  const openInMaps = useOpenInMaps();
  const target = {
    geo: lat !== null && lng !== null ? { lat, lng } : null,
    label: address ?? name,
  };
  const canOpen = mapsChoicesFor(target, Platform.OS).length > 0;
  return (
    <>
      {address !== null ? (
        <Text style={styles.street} selectable>
          {address}
        </Text>
      ) : area !== null ? (
        <Text style={styles.body}>{area}</Text>
      ) : null}
      {canOpen ? (
        <Pressable
          onPress={() => openInMaps(target)}
          accessibilityRole="link"
          accessibilityLabel={`${BOOKED_STOPS_COPY.openInMaps}: ${name}`}
          style={({ pressed }) => [styles.smallBtn, pressed && styles.pressed]}
        >
          <Icon name="location" size={14} color={color.text1} />
          <Text style={styles.smallBtnText}>{BOOKED_STOPS_COPY.openInMaps}</Text>
        </Pressable>
      ) : null}
    </>
  );
};

interface BrandChannels {
  email: string | null;
  phone: string | null;
}

const MessageBrandButton: React.FC<{
  /** null when the brand could not be read: Mingla support still answers. */
  brand: ExperienceBookedStopsCardProps["brand"];
  experienceTitle: string;
  eventId: string;
  bookedStartAt: string | null;
  timezone: string | null;
  orderRef: string | null;
}> = ({ brand, experienceTitle, eventId, bookedStartAt, timezone, orderRef }) => {
  const message = useBrandMessage({
    brand,
    viewer: { userId: null, name: null },
    entry: "offering",
  });
  const [opening, setOpening] = useState<boolean>(false);
  const subject = meetingPointContactSubject(experienceTitle, dayLabel(bookedStartAt, timezone));

  const onPress = useCallback(async (): Promise<void> => {
    if (message.available) {
      message.open({
        contextKind: "offering",
        contextId: eventId,
        offering: {
          id: eventId,
          title: experienceTitle,
          kind: "experience",
          startsAt: bookedStartAt,
          when: "upcoming",
        },
      });
      return;
    }
    setOpening(true);
    let channels: BrandChannels = { email: null, phone: null };
    try {
      if (brand === null) throw new Error("brand_unknown");
      const { data, error } = await supabase
        .from("business_public_brands_view")
        .select("contact_email, contact_phone")
        .eq("id", brand.id)
        .maybeSingle();
      if (error) throw error;
      const row = (data ?? {}) as { contact_email?: string | null; contact_phone?: string | null };
      channels = { email: row.contact_email ?? null, phone: row.contact_phone ?? null };
    } catch (error) {
      // The brand's channels could not be read: Mingla support still answers.
      console.warn(
        "[experience-stops] brand contact read failed",
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setOpening(false);
    }
    const path = meetingPointContactPath({ takesMessages: false, ...channels });
    const target =
      path === "email" && channels.email !== null
        ? meetingPointMailto(channels.email, subject)
        : path === "phone" && channels.phone !== null
          ? meetingPointTel(channels.phone)
          : null;
    openExternalUrl(
      target ??
        `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(
          `${subject}${orderRef !== null ? ` · ${orderRef}` : ""}`,
        )}`,
    );
  }, [bookedStartAt, brand, eventId, experienceTitle, message, orderRef, subject]);

  return (
    <>
      <Pressable
        onPress={() => {
          void onPress();
        }}
        disabled={opening}
        accessibilityRole="button"
        accessibilityLabel={`Message ${brand?.name ?? "your host"}`}
        accessibilityState={{ disabled: opening }}
        style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
        testID="booked-stops-message-brand"
      >
        <Icon name="chat" size={16} color={color.text1} />
        <Text style={styles.primaryBtnText}>{`Message ${brand?.name ?? "your host"}`}</Text>
      </Pressable>
      {message.overlays}
    </>
  );
};

export default ExperienceBookedStopsCard;

const styles = checkoutStyles(() => StyleSheet.create({
  card: {
    marginBottom: space[4],
    padding: space[4],
    borderRadius: radiusTokens.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    gap: space[3],
  },
  heading: { fontSize: 17, fontWeight: "700", color: color.text1 },
  stop: { flexDirection: "row", gap: space[3] },
  dot: {
    width: 24,
    height: 24,
    borderRadius: radiusTokens.full,
    backgroundColor: color.fill.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  dotText: { fontSize: 12, fontWeight: "700", color: color.text1 },
  stopBody: { flex: 1, gap: 4 },
  label: { fontSize: 11, fontWeight: "700", letterSpacing: 0.8, color: color.text3 },
  name: { fontSize: 15, fontWeight: "600", color: color.text1 },
  street: { fontSize: 14, lineHeight: 20, color: color.text2 },
  body: { fontSize: 14, lineHeight: 20, color: color.text2 },
  calm: { fontSize: 13, lineHeight: 18, color: color.text3 },
  warn: { fontSize: 14, lineHeight: 20, color: color.warningText, fontWeight: "600" },
  mpBox: {
    marginTop: space[1],
    padding: space[3],
    borderRadius: radiusTokens.md,
    backgroundColor: color.fill.tile,
    gap: 4,
  },
  mpHeading: { fontSize: 13, fontWeight: "700", color: color.text1 },
  mpText: { fontSize: 14, lineHeight: 20, color: color.text1 },
  meta: { fontSize: 12, color: color.text3 },
  smallBtn: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: space[1],
    minHeight: 36,
    paddingHorizontal: space[3],
    borderRadius: radiusTokens.full,
    borderWidth: 1,
    borderColor: color.line,
  },
  smallBtnText: { fontSize: 13, fontWeight: "600", color: color.text1 },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[2],
    minHeight: 48,
    borderRadius: radiusTokens.full,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tile,
  },
  primaryBtnText: { fontSize: 15, fontWeight: "600", color: color.text1 },
  ghostBtn: {
    alignSelf: "flex-start",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space[4],
    borderRadius: radiusTokens.full,
    borderWidth: 1,
    borderColor: color.line,
  },
  ghostBtnText: { fontSize: 14, fontWeight: "600", color: color.text1 },
  pressed: { opacity: 0.7 },
  skel: { backgroundColor: color.fill.tile, borderRadius: radiusTokens.sm },
  skelShort: { height: 10, width: 60 },
  skelLong: { height: 14, width: "70%" },
}));
