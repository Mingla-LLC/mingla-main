export const stayGuestKeys = {
  all: ["stayGuest"] as const,
  // Issue #5022 — the signed-in guest's money lines for one stay.
  money: (userId: string, groupId: string, state: string) =>
    ["stayGuest", "money", userId, groupId, state] as const,
  detail: (venueId: string) => [...stayGuestKeys.all, "detail", venueId] as const,
  search: (
    venueId: string,
    checkIn: string,
    checkOut: string,
    adults: number,
    children: number,
  ) =>
    [
      ...stayGuestKeys.all,
      "search",
      venueId,
      checkIn,
      checkOut,
      adults,
      children,
    ] as const,
  group: (groupId: string) => [...stayGuestKeys.all, "group", groupId] as const,
  mine: (userId: string) => [...stayGuestKeys.all, "mine", userId] as const,
};
