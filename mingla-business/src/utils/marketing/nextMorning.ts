/** The next 8 AM on this device's clock: later today before 8, otherwise tomorrow. */
export function nextMorning(now: Date): Date {
  const morning = new Date(now);
  morning.setHours(8, 0, 0, 0);
  if (morning.getTime() <= now.getTime()) morning.setDate(morning.getDate() + 1);
  return morning;
}
