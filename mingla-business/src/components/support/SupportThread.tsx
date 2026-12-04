/**
 * SupportThread — one support request's conversation, for hosts and staff.
 *
 * #4734: one component on every platform. The keyboard behaviour that used to
 * be injected here (a native wrapper beside a web passthrough) now lives in the
 * Host chat kit, which reaches the native keyboard library only through the
 * platform-split wrappers, so no file on the web path imports it
 * (I-1104-NO-KBC-ON-WEB). The kit loads with the support screens
 * (LazySupportScreens).
 */

import React from "react";

import { SupportThreadCore, type SupportThreadEmbedding } from "./SupportThreadCore";

export type SupportThreadProps = {
  ticketId: string;
  staffMode?: boolean;
  /** #4420 — inside Help & Support's "A person" pane. */
  embedded?: SupportThreadEmbedding;
};

export const SupportThread: React.FC<SupportThreadProps> = ({ ticketId, staffMode = false, embedded }) => (
  <SupportThreadCore ticketId={ticketId} staffMode={staffMode} embedded={embedded} />
);

export default SupportThread;
