/**
 * #4764 — words of the text-everyone kit.
 * [TRANSITIONAL] Exit condition: Seth approves the words on #4764.
 */

/** [TRANSITIONAL] Exit condition: Seth approves the words on #4764. {link} is minted per guest by the server. */
export const INVITE_SMS_TEMPLATE =
  "Mingla: {brand} invited you to {event}, {date}, {time}. Tap your personal link: {link} Reply STOP to opt out.";

export const renderInviteSms = (v: { brand: string; event: string; date: string; time: string; link: string }): string =>
  INVITE_SMS_TEMPLATE.replace("{brand}", v.brand)
    .replace("{event}", v.event)
    .replace("{date}", v.date)
    .replace("{time}", v.time)
    .replace("{link}", v.link);

export const CONFIRM_TITLE = "Text invites";
export const SEND = "Send";
export const SEND_ON_PUBLISH = "Send on publish";
export const CANCEL = "Cancel";
export const TEXT_THE_REST_FROM_MY_PHONE = "Text the rest from my phone";
export const LEFT_AS_NOT_SENT = "Anyone left shows as Not sent on the guest list.";
export const LEAVE_SCREEN = "You can leave this screen. Sending keeps going.";
export const SEE_GUEST_LIST = "See guest list";
export const SEND_FAILED = "Invites didn't send. Try again.";

/** [TRANSITIONAL] Exit condition: Seth approves the words on #4764. */
export const CONSENT_LINE = "Each person gets one invite with their own link. They can reply STOP to opt out.";

export const publishLine = (event: string): string => `Texts go out the moment ${event} is published.`;
export const countLine = (n: number): string => `${n} ${n === 1 ? "person" : "people"}`;
export const allowanceLine = (left: number, after: number): string => `Texts left this month ${left} → ${after}`;
export const overLimitLine = (left: number, rest: number): string =>
  `Mingla can text ${left} now. Send the other ${rest} by Email, Push or Text from my phone.`;
export const textNowRow = (left: number): string => `Text ${left} now`;
export const emailRestRow = (rest: number): string => `Email the other ${rest}`;
export const pushRestRow = (rest: number): string => `Push the other ${rest}`;
export const progressLine = (done: number, total: number): string => `Sent ${done} of ${total}`;
export const failedLine = (k: number): string => `${k} couldn't send`;
export const finishToast = (sent: number, skipped: number): string =>
  skipped > 0 ? `${sent} sent · ${skipped} skipped` : `${sent} invites sent.`;

/** The preview bubble: dateLabel already carries date and time; the link is shown as a stand-in. */
export const invitePreviewText = (brand: string, event: string, dateLabel: string, link = "usemingla.com/i/…"): string =>
  `Mingla: ${brand} invited you to ${event}, ${dateLabel}. Tap your personal link: ${link} Reply STOP to opt out.`;

/** Text from my phone: the host's own message has no Mingla personal link and no STOP line. */
export const fromMyPhoneText = (brand: string, event: string, dateLabel: string): string =>
  `${brand} invited you to ${event}, ${dateLabel}.`;
