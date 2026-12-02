/**
 * #4691 — Requests at a hotel: "Rooms" (the room reservations the Stay
 * workspace kept under Reservations: needs a response, awaiting payment,
 * confirmed, cancelled, add a reservation) beside the venue's own hire and
 * offer requests.
 *
 * Rooms opens first while a room request waits for an answer; otherwise the
 * hire requests keep their place as the first view. With only one of the two
 * to show, that one renders alone (no tabs).
 *
 * Loaded on intent from the Host venue owner; `hireRequests` is the venue
 * shell's own Requests module element.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { space } from "../../constants/designSystem";
import { useStayStaffReservationList } from "../../hooks/useStayStaffReservations";
import { Tabs } from "../ui/Tabs";
import { StayReservationsModule } from "./StayReservationsModule";
import { defaultStayRequestsTab, type StayRequestsTab } from "./stayRequestsTabModel";

export interface StayRequestsTabsProps {
  venueId: string;
  /** Room reservations are shown to this person here. */
  showRooms: boolean;
  /** The venue takes hire or offer requests this person may see. */
  showHire: boolean;
  /** The ordinary venue Requests module. */
  hireRequests: React.ReactNode;
  /** A Calendar or deep link opened one hire request: start on those. */
  openHireFirst?: boolean;
}

export function StayRequestsTabs({
  venueId,
  showRooms,
  showHire,
  hireRequests,
  openHireFirst = false,
}: StayRequestsTabsProps): React.ReactElement {
  const list = useStayStaffReservationList(showRooms ? venueId : null);
  const needingResponse = useMemo(
    () =>
      (list.data?.groups ?? []).filter((group) => group.state === "request_pending")
        .length,
    [list.data?.groups],
  );
  const [tab, setTab] = useState<StayRequestsTab>(showHire ? "hire" : "rooms");
  // Choose the first view once, when the room list first answers, unless the
  // host already picked a tab or came for one hire request.
  const chosenRef = useRef(openHireFirst);
  useEffect(() => {
    if (chosenRef.current || list.data === undefined) return;
    chosenRef.current = true;
    setTab(
      defaultStayRequestsTab({
        showRooms,
        showHire,
        roomRequestsNeedingResponse: needingResponse,
      }),
    );
  }, [list.data, needingResponse, showHire, showRooms]);

  if (!showHire) return <StayReservationsModule venueId={venueId} />;
  if (!showRooms) return <>{hireRequests}</>;

  return (
    <View style={styles.root} testID="venue-requests-tabs-host">
      <Tabs
        items={[
          {
            key: "rooms",
            label: "Rooms",
            count: needingResponse > 0 ? needingResponse : undefined,
            testID: "venue-requests-tab-rooms",
          },
          { key: "hire", label: "Hire and offers", testID: "venue-requests-tab-hire" },
        ]}
        value={tab}
        onChange={(next) => {
          chosenRef.current = true;
          setTab(next);
        }}
        style={styles.tabs}
        testID="venue-requests-tabs"
      />
      <View style={styles.body}>
        {tab === "rooms" ? (
          <StayReservationsModule venueId={venueId} />
        ) : (
          hireRequests
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  tabs: { paddingHorizontal: space[4], flexShrink: 0 },
  body: { flex: 1, minHeight: 0 },
});

export default StayRequestsTabs;
