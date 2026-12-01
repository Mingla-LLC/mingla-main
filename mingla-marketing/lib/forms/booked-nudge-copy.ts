// #4238 wave 2 — the words of the "You're booked" nudge into Mingla Host, by
// business type (approved copy; ₦ and ’ are intended). Server-rendered only.
import type { BusinessType } from './business-type'

export interface BookedNudgeCopy {
  /** Phone headline ("Get Mingla Host and let Ari …"). */
  headline: string
  /** Computer headline (no "Get Mingla Host and " prefix, "… before we talk"). */
  desktopHeadline: string
  sub: string
  prompt: string
  reply: string
  bullets: [string, string, string]
}

export const BOOKED_EYEBROW = 'Before your call · 2 minutes'
export const ARI_HEADER = 'Ari, your assistant in Mingla Host'
export const ARI_CONFIRM_LINE = 'Ari drafts it, and nothing changes until you tap Confirm.'
export const SUPPORT_TITLE = 'Stuck? A real person is in the app.'
export const SUPPORT_BODY = 'Ask Ari to get the Mingla team, or chat with us from Account › Help & Support.'
export const ON_THE_CALL = 'On the call we’ll show you'
export const QR_CAPTION = 'Or scan to get the app'
export const LATER = 'I’ll do it later'
export const BUTTON_IOS = 'Get Mingla Host on the App Store'
export const BUTTON_ANDROID = 'Get Mingla Host on Google Play'
export const BUTTON_COMPUTER = 'Start with Ari on Mingla Host web'

export const BOOKED_NUDGE: Record<BusinessType, BookedNudgeCopy> = {
  events: {
    headline: 'Get Mingla Host and let Ari set up your next event',
    desktopHeadline: 'Let Ari set up your next event before we talk',
    sub: 'Tell Ari about your next show. It drafts the event, tickets and page, so on the call we can walk through your own event.',
    prompt: 'Create a ticketed event: Harmattan Club Live, Sat 13 Dec, 8pm. Early bird ₦5,000, regular ₦8,000.',
    reply: 'Here’s the draft: Harmattan Club Live, Sat 13 Dec, 8pm, with 2 ticket types. Check it, then tap Confirm.',
    bullets: ['Selling tickets in naira, paid out to your bank', 'Your guest list, door check-in and scanner team', 'Ads and Blasts that fill the room'],
  },
  restaurants: {
    headline: 'Get Mingla Host and let Ari set up your restaurant',
    desktopHeadline: 'Let Ari set up your restaurant before we talk',
    sub: 'Tell Ari about your place. It drafts your venue page, so on the call we can show you Mingla with your own restaurant.',
    prompt: 'Set up my restaurant: Lantern Room, Victoria Island, Lagos. Open Tue–Sun, 12pm–11pm.',
    reply: 'Here’s your venue draft: Lantern Room, Victoria Island. Check it, then tap Confirm. Next, we can add your menu.',
    bullets: ['Your menu and table QR ordering', 'Table reservations, with deposits if you want them', 'Bringing regulars back on quiet nights'],
  },
  hotels: {
    headline: 'Get Mingla Host and let Ari set up your property',
    desktopHeadline: 'Let Ari set up your property before we talk',
    sub: 'Tell Ari about your property. It drafts your listing, so on the call we can show you Mingla with your own rooms.',
    prompt: 'Set up my hotel: The Harmattan, Ikoyi, Lagos. We have 24 rooms.',
    reply: 'Here’s your property draft: The Harmattan, Ikoyi. Check it, then tap Confirm. Next, we can add your rooms and prices.',
    bullets: ['Rooms, nightly prices and direct bookings', 'Your restaurant, bar or rooftop as events and experiences', 'Room QR ordering from your menu'],
  },
  generic: {
    headline: 'Get Mingla Host and let Ari set you up',
    desktopHeadline: 'Let Ari set you up before we talk',
    sub: 'Tell Ari what you host. It drafts your first listing, so on the call we can show you Mingla with your own work.',
    prompt: 'Set up my brand: Harmattan Club, Lagos. We run monthly events.',
    reply: 'Here’s your brand draft: Harmattan Club, Lagos. Check it, then tap Confirm.',
    bullets: ['Selling tickets and bookings in naira', 'Your public page, guest list and check-in', 'Ads and Blasts that bring people back'],
  },
}
