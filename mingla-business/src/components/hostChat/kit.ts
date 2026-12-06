/**
 * #4734 — the Host chat kit's one public surface. Everything a chat screen
 * needs at run time comes from here, and this file is reached ONLY through
 * the chat loaders' import() (LazySupportScreens.tsx, app/team/index.tsx,
 * app/messages/[conversationId].tsx, app/messages/enquiry/[enquiryId].tsx,
 * LazyGroupChatPanel.tsx, ari/ariChatKit.ts), which hand it to their area's
 * holder (supportChatKit.ts, teamChatKit.ts, brandChatKit.ts, …), so
 * the kit loads on intent and stays out of the eager web bundle and `__common`
 * (I-HOST-CHAT-ONE-KIT, hostChat/__tests__/issue_4734_one_kit.invariant.test.ts).
 */
import { addHostChatEnglish } from "../../i18n/hostChatEnglish";

export { HostChatBubble, HostChatDayLabel, HostChatSystemLine, type HostChatBubbleProps, type HostChatDelivery } from "./HostChatBubble";
export { linkifyMessageText, type MessageLinkToken } from "./hostChatLinks";
export { copyHostChatText } from "./copyHostChatText";
export { pendingOutbox, useHostChatOutbox, type HostChatOutbox, type HostChatOutboxItem } from "./hostChatOutbox";
export { HostChatComposer, HostChatKeyboardFrame, type HostChatComposerProps, type HostChatSendError } from "./HostChatComposer";
export { HostChatText, type HostChatTextProps } from "./HostChatText";
export { HostChatThread, type HostChatThreadHandle, type HostChatThreadProps } from "./HostChatThread";
export { chatDayLabel, chatTimeLabel } from "./chatTime";
export { buildHostChatRows, type HostChatMessageFacts, type HostChatPosition, type HostChatRow } from "./hostChatRows";
export { hostChatChrome } from "./hostChatLayout";
export { splitMentions } from "./hostChatSegments";
export { openHostChatLink } from "./openHostChatLink";

// #4734 gap 2: the kit's words (chat.link_failed, chat.copy, chat.not_sent, …)
// are locale keys. Their English rides the kit chunk; other languages have them
// in their own lazy brandGroupMedia.json.
addHostChatEnglish();
