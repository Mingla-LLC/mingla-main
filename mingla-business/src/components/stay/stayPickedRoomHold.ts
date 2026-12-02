import {
  stayRoomDisplayName,
  type StayRoomSearchUnit,
} from "@mingla/brand-rendering/stayRoomSearch";

import {
  fetchFrontDeskDay,
  runFrontDeskAction,
} from "../../services/stayFrontDeskService";
import type { StayStaffReservationGroup } from "../../types/stayReservation";

/**
 * #4691 D1 — after the reservation is created, hold the room staff picked:
 * the front desk's `assign` on the first room of that room type's line. Only
 * a confirmed reservation can be given a room; one waiting on a payment link
 * gets its room at the front desk once paid. Never throws: the booking stands
 * either way, and the answer is a sentence for the success screen.
 */
export async function holdPickedRoom(input: {
  venueId: string;
  group: StayStaffReservationGroup;
  unit: StayRoomSearchUnit;
}): Promise<{ held: boolean; message: string }> {
  const room = stayRoomDisplayName(input.unit.name);
  const line = input.group.lines.find(
    (candidate) => candidate.kind === "room" && candidate.offeringId === input.unit.offeringId,
  );
  if (line === undefined) {
    return { held: false, message: `${room} wasn't part of this reservation. Give a room at the front desk.` };
  }
  if (input.group.state !== "confirmed") {
    return {
      held: false,
      message: `${room} is held once the guest pays. Give it at the front desk if it is still free.`,
    };
  }
  try {
    await runFrontDeskAction({
      action: "assign",
      lineId: line.lineId,
      ordinal: 1,
      unitId: input.unit.unitId,
      expectedVersion: null,
    });
    return { held: true, message: `${room} is held for ${input.group.guest.name}.` };
  } catch {
    // Taken meanwhile: say which room the guest has instead, when the desk knows.
    let other: string | null = null;
    if (line.roomCheckIn !== null) {
      try {
        const day = await fetchFrontDeskDay(input.venueId, line.roomCheckIn);
        const mine = [...day.arriving, ...day.inHouse].find((g) => g.lineId === line.lineId && g.ordinal === 1);
        if (mine?.unitName) other = stayRoomDisplayName(mine.unitName);
      } catch {
        other = null;
      }
    }
    return {
      held: false,
      message:
        other !== null
          ? `${room} was taken meanwhile; the guest has ${other}. Change it at the front desk.`
          : `${room} was taken meanwhile; the guest has another room. Change it at the front desk.`,
    };
  }
}

