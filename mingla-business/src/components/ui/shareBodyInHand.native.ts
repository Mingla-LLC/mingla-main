// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): the share sheet presents one native window, never a loading one that is swapped for the real one
import type { ComponentType } from 'react';
import { ShareBody, type ShareBodyProps } from './ShareModalContent';

/**
 * #4764 — phones ship the whole app in one file, so there is nothing to load.
 *
 * The Hub mounts ShareModal lazily. When its body was lazy too, the two waits
 * overlapped and React built the sheet twice: a "Preparing share" window, then
 * the real one about 20 ms later. When the first was still opening, iPhone
 * refused the second and Share stayed dead until the app restarted.
 */
export const shareBodyInHand: ComponentType<ShareBodyProps> | null = ShareBody;
