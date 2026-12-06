/**
 * Help-centre video registry (#help-video-centre).
 *
 * Mirrors `content/cities/registry.ts`: one typed record per video, consumed by
 * the route registry, `generateStaticParams`, metadata and VideoObject schema.
 *
 * `bambooEntryId` is the Bamboo Cloud entry. The HLS ladder is public per entry,
 * so the site plays it through its own player rather than Bamboo's iframe —
 * keeping the cutout surface intact and giving every video a real URL.
 * A record with `bambooEntryId: null` renders the poster + "coming soon" state,
 * so the page ships before every scene is recorded.
 */

export const HELP_CHAPTERS = [
  {
    id: 'getting-started',
    label: 'Getting started',
    blurb: 'Download the app, sign in, and set your brand up properly. Start here.',
  },
  {
    id: 'creating',
    label: 'Creating what you sell',
    blurb: 'Ticketed events, RSVPs, experiences, trips, venues and rooms — each one end to end.',
  },
  {
    id: 'selling',
    label: 'Selling and running it',
    blurb: 'Take the money, run the door, refund a guest, and market to the people who came.',
  },
] as const

export type HelpChapterId = (typeof HELP_CHAPTERS)[number]['id']

/** Intent filters. These are jobs people arrive with, not chapter numbers. */
export const HELP_INTENTS = [
  'Get set up',
  'Sell tickets',
  'Take RSVPs',
  'Run a venue',
  'Sell a trip',
  'Get paid',
  'Run the door',
  'Market to customers',
] as const

export type HelpIntent = (typeof HELP_INTENTS)[number]

/** A place the step sends you. External hrefs open in a new tab. */
export interface HelpStepLink {
  readonly label: string
  readonly href: string
}

export interface HelpStep {
  readonly title: string
  readonly body: string
  /**
   * The things this step names, made clickable. A step that says "go to the
   * download page" should be actionable from the page itself — otherwise the
   * reader has to retype a URL they were just shown.
   */
  readonly links?: readonly HelpStepLink[]
}

export interface HelpVideoRecord {
  readonly slug: string
  readonly episode: number
  readonly title: string
  /** One line under the card and the <meta description> stem. */
  readonly blurb: string
  /** mm:ss as published. */
  readonly duration: string
  /** ISO 8601 duration for VideoObject schema. */
  readonly durationIso: string
  readonly chapter: HelpChapterId
  readonly intents: readonly HelpIntent[]
  readonly surfaces: readonly ('Web' | 'iOS' | 'Android')[]
  readonly bambooEntryId: string | null
  readonly uploadedAt: string
  /**
   * Attach the sidecar VTT at `public/help/captions/<slug>.vtt` as a soft
   * caption track.
   *
   * FALSE when the master already has subtitles burned into the picture —
   * attaching a track there renders both at once, stacked. Scene 01 shipped
   * burned in and stays that way (replacing a published video mints a new URL
   * and breaks every existing link); from scene 02 the renders carry no burned
   * text, so this is true and the viewer gets a caption they can switch off.
   */
  readonly hasCaptions: boolean
  readonly steps: readonly HelpStep[]
}

export const HELP_VIDEOS: readonly HelpVideoRecord[] = [
  {
    slug: 'getting-the-apps',
    episode: 1,
    title: 'Getting the apps',
    blurb: 'Where to find Mingla and Mingla Host, and which one you need.',
    duration: '0:46',
    durationIso: 'PT46S',
    chapter: 'getting-started',
    intents: ['Get set up'],
    surfaces: ['Web', 'iOS', 'Android'],
    bambooEntryId: '0_rs30f782',
    uploadedAt: '2026-09-11',
    // Burned into the picture — verified on the Bamboo master. A soft track
    // here would double every line.
    hasCaptions: false,
    steps: [
      {
        title: 'Open usemingla.com',
        body: 'Mingla has two sides — one for finding something to do, one for hosting it.',
        links: [{ label: 'usemingla.com', href: 'https://usemingla.com' }],
      },
      {
        title: 'Go to the download page',
        body:
          'It detects your phone: an iPhone goes to the App Store, an Android to Google Play. Or scan the QR code with your camera. That page is the Explorer app — Mingla Host is downloaded from the Host page instead.',
        links: [
          { label: 'Explorer · usemingla.com/download', href: 'https://usemingla.com/download' },
          { label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' },
        ],
      },
      {
        title: 'Pick the right app',
        body:
          'Mingla is for exploring. Mingla Host is for venues, promoters and trip organisers. They are separate downloads.',
        links: [
          { label: 'Mingla · App Store', href: 'https://apps.apple.com/app/id6760440898' },
          {
            label: 'Mingla · Google Play',
            href: 'https://play.google.com/store/apps/details?id=com.mingla.app.v2',
          },
          { label: 'Mingla Host · App Store', href: 'https://apps.apple.com/app/id6768737367' },
          {
            label: 'Mingla Host · Google Play',
            href: 'https://play.google.com/store/apps/details?id=com.sethogieva.minglabusiness',
          },
        ],
      },
      {
        title: 'For the business side, go to host.usemingla.com',
        body:
          'Sign in with Apple, Google or email — the same account works on the web and in the app.',
        links: [{ label: 'host.usemingla.com', href: 'https://host.usemingla.com' }],
      },
    ],
  },
  {
    slug: 'sign-up-and-create-a-brand',
    episode: 2,
    title: 'Sign up and create your brand',
    blurb: 'Your account, then the brand people actually see — name, contact, cover and colours.',
    duration: '3:55',
    durationIso: 'PT3M55S',
    chapter: 'getting-started',
    intents: ['Get set up'],
    surfaces: ['Web', 'iOS'],
    bambooEntryId: '0_0l13f021',
    uploadedAt: '2026-09-11',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Sign in with a code',
        body:
          'There is no password to invent. Give Mingla an email and it sends a six-digit code. Apple and Google work too, and land you in the same place.',
        links: [{ label: 'host.usemingla.com', href: 'https://host.usemingla.com' }],
      },
      {
        title: 'Create a brand from either entry point',
        body:
          'The to-do list on your home screen, or the brand dropdown in the top bar — same destination. Five steps, and only the first is compulsory.',
      },
      {
        title: 'Name, tagline and description',
        body:
          'Use the name people say out loud. Then a short bio, up to 200 characters: the FIRST LINE becomes your tagline, then leave a blank line and write the rest. That is why a brand page reads as a headline and a paragraph.',
      },
      {
        title: 'Address, phone and socials',
        body:
          'Your address pre-fills the venue on anything you publish, and the phone country matters because the dial code travels with the number. Paste full social links, not handles. Nothing is compulsory — an empty field simply does not show on your page.',
      },
      {
        title: 'Add a video cover',
        body:
          'A cover can be video, up to 15 seconds and under 100 MB. Trim, flip, mute or change speed first. It uploads in the background: close the sheet, close the app, and it is waiting for you when you come back.',
      },
      {
        title: 'Make it yours',
        body:
          'Pick a colour and watch the live preview change. Choose a typeface from sans, serif, display or handwriting, and a small animation that plays once when someone opens your page. The Mingla default is a starting point, not a rule.',
      },
    ],
  },
  {
    slug: 'connect-a-bank-and-get-paid',
    episode: 3,
    title: 'Connect a bank and get paid',
    blurb:
      'Stripe for most countries, Paystack for Nigeria — and why your address, not a menu, picks the rail.',
    duration: '1:58',
    durationIso: 'PT1M58S',
    chapter: 'getting-started',
    intents: ['Get set up', 'Get paid'],
    surfaces: ['Web', 'iOS'],
    bambooEntryId: '0_jtcuedgh',
    uploadedAt: '2026-09-12',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'It lives on the brand, not your account',
        body:
          'Every brand you run has its own bank. Open your account, pick the brand, and scroll to Payments and Bank. Same path on the web — same place, same account, whichever screen is nearest.',
        links: [{ label: 'host.usemingla.com', href: 'https://host.usemingla.com' }],
      },
      {
        title: 'Free publishes without one',
        body:
          'A free event, an RSVP, a venue listing — none of it needs a bank. Connecting one is the step that turns your page into something people can pay you for.',
      },
      {
        title: 'Your bank details never touch Mingla',
        body:
          'Accept the Mingla Host terms and Stripe’s own secure pages take your business and bank details. Mingla gets back one answer — connected, or not connected. Never your numbers. You are the seller of your event: on Stripe, each sale is made on your own Stripe account. In Nigeria, UseMingla Limited collects the payment through Paystack and transfers it to you. When a sale clears, Stripe or Paystack send the payout to the bank you connected — about a day after each payment.',
      },
      {
        title: 'Your address chooses your payment network',
        body:
          'A brand belongs to one country. Put a Lagos address on a brand and Mingla has already decided: Nigeria, naira, Paystack. Everywhere else goes to Stripe in that country’s currency. Operating in two countries means two brands — the app says so itself.',
      },
      {
        title: 'Nigeria is quicker, not harder',
        body:
          'No hosted page, no documents, no waiting for review. Choose your bank, type your ten-digit account number, tap verify. Paystack checks it against the bank and sends back the name on the account before you commit — so a wrong digit is caught before a payout goes anywhere.',
      },
      {
        title: 'What Mingla keeps',
        body:
          'Mingla keeps 4.5% of the ticket price on each paid sale (a 1.5% Mingla fee and a 3% service fee). You choose whether Buyers pay it on top. Mingla pays payment-provider card processing. Stripe’s automatic-tax fee (about 0.5%) is paid by you and shown separately.',
      },
    ],
  },
  {
    slug: 'sell-tickets-to-a-one-night-event',
    episode: 4,
    title: 'Sell tickets to a one-night event',
    blurb:
      'A one-night event from start to finish: the seven steps, a ticket priced in dollars, and the live page it ends on.',
    duration: '2:38',
    durationIso: 'PT2M38S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_n8x2zpdb',
    uploadedAt: '2026-09-14',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Start from your brand’s Home',
        body:
          'In Mingla Host, tap +, choose Create event, then Ticketed event. Every paid event goes through the same seven steps.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Step 1 — the basics',
        body:
          'Give it a name and choose the format: in person, online, or both. Pick an event type, the vibe tags and every genre you will play — they all show up as tags on your event page — then write a short description of the night.',
      },
      {
        title: 'Step 2 — when',
        body:
          'Choose a single date, then when doors open and when it ends. A night can run past midnight: doors at 9 PM and an end at 3 AM is one six-hour event, and Mingla works out the length for you.',
      },
      {
        title: 'Step 3 — where',
        body:
          'Name the venue and search for the address. With Hide address on, only people with a ticket see where it is.',
      },
      {
        title: 'Step 4 — cover, photos and theme',
        body:
          'Add a video cover of up to fifteen seconds; Mingla uploads it and gets it ready. Add up to eight more photos under it, which guests swipe through after the video. Then choose a colour, a typeface and a little motion — the preview changes as you pick.',
      },
      {
        title: 'Step 5 — tickets',
        body:
          'Name the ticket and set the price — it is in your brand’s currency, dollars here — and how many you are selling. Turn on a waitlist for when it sells out, and allow transfers so a guest can pass a ticket on. Save it to see the tickets available and the maximum revenue.',
      },
      {
        title: 'Steps 6 and 7 — check, then publish',
        body:
          'Keep the event public so anyone on Mingla can find it. Step seven checks demand and competition and gives a likely turnout — a band, not a promise. Publish, and sales open straight away.',
      },
      {
        title: 'Your live page',
        body:
          'The cover plays, your photos sit underneath, your tags are right there, and it shows how many tickets are left. Every customer Mingla drives your way lands on this page.',
      },
    ],
  },
  {
    slug: 'sell-tickets-to-an-event-in-nigeria',
    episode: 5,
    title: 'Sell tickets to an event in Nigeria',
    blurb:
      'The same seven steps on a Nigerian brand — a Lagos timezone, a ticket priced in naira, and Paystack underneath.',
    duration: '2:37',
    durationIso: 'PT2M37S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_une8ejmf',
    uploadedAt: '2026-09-14',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Switch to your Nigerian brand',
        body:
          'A brand belongs to one country. On Home, tap the brand name and pick your Nigerian brand, then tap +, Create event and Ticketed event.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'The basics don’t change',
        body:
          'Name it, set the format and the event type, then the vibe tags and every genre you will play — afrobeats, afro house, amapiano. They all show up as tags on your event page. Add a line or two about the night.',
      },
      {
        title: 'Date, doors and a Lagos timezone',
        body:
          'Pick the date, when doors open and when it ends. Then check the timezone: this night is in Lagos, so set it to Lagos.',
      },
      {
        title: 'Venue and a hidden address',
        body:
          'Name the venue, search for the address and pick it. Hide address keeps it for ticket holders only.',
      },
      {
        title: 'Keep working while the cover processes',
        body:
          'Choose a video cover. Processing can take a while and you do not have to watch it: close the sheet and set the theme in the meantime. Come back and the cover is ready — then add up to eight photos and tap Use this cover.',
      },
      {
        title: 'Price it in naira',
        body:
          'Tickets work exactly as they do on a Stripe brand, but the price is in naira. That is the one real difference: this brand is set up in Nigeria, so it runs on Paystack. Add a waitlist, allow transfers and save.',
      },
      {
        title: 'Check and publish',
        body:
          'Keep it public with transfers on. Step seven checks demand and competition and gives a likely range, not a promise. Publish, and sales open straight away — every customer Mingla drives your way lands on the live page.',
      },
    ],
  },
  {
    slug: 'sell-tickets-to-a-multi-day-event',
    episode: 6,
    title: 'Sell tickets to a multi-day event',
    blurb:
      'Three dates on one event page, priced per day, so a guest buys a pass for each day they choose.',
    duration: '3:16',
    durationIso: 'PT3M16S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_qqf5oi21',
    uploadedAt: '2026-09-14',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Start a ticketed event',
        body:
          'From your brand’s Home, tap +, choose Create event, then Ticketed event. Step one is the same as any event; use the description to say how the days work.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Choose Multi-date and add each day',
        body:
          'In step two, choose Multi-date and add each day with its own start and end — Sunday can start in the afternoon while Friday and Saturday run late. You need at least two dates.',
      },
      {
        title: 'Per day: a pass for each day',
        body:
          'Once there are two dates, Mingla asks how guests pay for multiple days. Per day means a guest buys a pass for each day they choose.',
      },
      {
        title: 'Venue and cover',
        body:
          'Name the venue, search for the address and pick it; with Hide address on, only ticket holders see where it is. Add a video cover, close the sheet once it has uploaded, and set the theme while Mingla gets it ready in the background.',
      },
      {
        title: 'Price one day',
        body:
          'Because you chose Per day, the ticket price is for one day. Say in the ticket description that guests pick their nights at checkout, set how many, turn on the waitlist, allow transfers and save. In settings, keep it public and turn on in-person payments if you will sell at the door.',
      },
      {
        title: 'Preview what a guest sees',
        body:
          'Step seven gives a likely turnout — a band, not a promise. The preview shows each date in its own box: tick Friday and Saturday and, priced per day, the total is two passes.',
      },
      {
        title: 'Publish every date at once',
        body:
          'Publish, and all three dates go on sale at once, on one page for the whole weekend. Every customer Mingla drives your way lands right here.',
      },
    ],
  },
  {
    slug: 'sell-tickets-to-a-multi-day-event-in-nigeria',
    episode: 7,
    title: 'Sell tickets to a multi-day event in Nigeria',
    blurb:
      'A two-night weekend in Lagos on one page — a Lagos timezone, per-day passes in naira, and guests picking their days.',
    duration: '3:15',
    durationIso: 'PT3M15S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_bwrlkp2u',
    uploadedAt: '2026-09-14',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Start from your Nigerian brand',
        body:
          'From its Home, tap +, choose Create event, then Ticketed event. The basics don’t change: name, format, event type, vibe tags and genres. Use the description to say how the nights differ.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Multi-date, in Lagos time',
        body:
          'In step two, choose Multi-date and set the timezone first — this weekend is in Lagos. Then add each day with its own hours; you need at least two.',
      },
      {
        title: 'Choose Per day',
        body:
          'With two dates in, choose how guests pay. Per day means a separate pass for each day a guest picks.',
      },
      {
        title: 'Venue, cover and photos',
        body:
          'Name the venue, search for the address and pick it, with Hide address on. Add a video cover, close the sheet and set the theme while Mingla finishes it in the background. Come back, add up to eight photos and tap Use this cover.',
      },
      {
        title: 'A per-day price in naira',
        body:
          'In the ticket description, say guests can pick Saturday, Sunday or both. The price is in naira, per day. Set the capacity, turn on the waitlist and transfers, and save.',
      },
      {
        title: 'Door sales, check, publish',
        body:
          'Keep it public with transfers on, and turn on in-person payments for door sales. Step seven checks demand and competition and gives a likely range, not a promise. Publish, and both dates go on sale at once.',
      },
      {
        title: 'Guests pick their days',
        body:
          'On the live page, down in tickets, a guest ticks the days they want — tick both and the total covers two passes. Every customer Mingla drives your way lands right here.',
      },
    ],
  },
  {
    slug: 'sell-tickets-to-a-weekly-event',
    episode: 8,
    title: 'Sell tickets to a weekly event',
    blurb:
      'An event that happens every week: choose Recurring, set a weekly pattern, and decide when the run ends.',
    duration: '3:09',
    durationIso: 'PT3M9S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_rblje1is',
    uploadedAt: '2026-09-14',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Start on the brand that is hosting',
        body:
          'Switch to it from Home, then tap +, Create event and Ticketed event. The basics are the same as any event; add a short description so guests know what a night looks like.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Choose Recurring',
        body:
          'In step two, choose Recurring. Set the first date, then when doors open and when the night ends, then the repeat pattern — weekly, on the night it happens.',
      },
      {
        title: 'Choose when the run ends',
        body:
          'A recurring event always needs an end: after a set number of nights, or on a date. The summary shows the whole schedule, in your timezone.',
      },
      {
        title: 'Venue, cover and photos',
        body:
          'Name the venue and search for the address; with Hide address on, only ticket holders see it. Add a video cover — the sheet updates on its own when it is ready — then up to eight photos and a theme.',
      },
      {
        title: 'Tickets and door sales',
        body:
          'Name and describe the ticket, set the price and how many seats you have, turn on a waitlist and allow transfers. Keep it public, and turn on in-person payments if you sell at the door.',
      },
      {
        title: 'Check and publish',
        body:
          'Step seven checks demand for your next date and gives a likely range, not a promise. Publish, and sales open straight away.',
      },
    ],
  },
  {
    slug: 'sell-tickets-to-an-online-event',
    episode: 9,
    title: 'Sell tickets to an online event',
    blurb:
      'A ticketed stream: the format set to Online, a link instead of an address, and an unlimited pass sold online only.',
    duration: '3:13',
    durationIso: 'PT3M13S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_sjuzje7s',
    uploadedAt: '2026-09-14',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Set the format to Online',
        body:
          'From your brand’s Home, tap +, Create event, then Ticketed event. Name it and set the format to Online. Pick an event type, vibe tags and genres, then say what the stream is and what guests get from it.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Date and times',
        body:
          'In step two, pick the date, when the stream starts and when it ends.',
      },
      {
        title: 'A link, not an address',
        body:
          'Because it is online, step three asks for the link instead of an address. Only ticket holders get it.',
      },
      {
        title: 'Cover, photos and theme',
        body:
          'Add a video cover, then up to eight more photos that guests swipe through after the video, then a colour, a typeface and a little motion.',
      },
      {
        title: 'An unlimited pass sold online only',
        body:
          'Name the pass, describe it and set the price. A stream has no room to fill, so turn on unlimited capacity. Under Available at, choose Online only. Set how many one person can buy, allow transfers and save.',
      },
      {
        title: 'Settings, preview, publish',
        body:
          'Keep it public. A private guest list hides who is going but still shows how many. Step seven shows the event the way guests will see it — publish, and sales open straight away. Every customer Mingla drives your way lands on the live page.',
      },
    ],
  },
  {
    slug: 'sell-tickets-to-an-online-event-from-nigeria',
    episode: 10,
    title: 'Sell tickets to an online event from Nigeria',
    blurb:
      'A live-streamed event on a Nigerian brand — Lagos time, a stream link, and a pass priced in naira and sold online only.',
    duration: '2:48',
    durationIso: 'PT2M48S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_u4q5mdaj',
    uploadedAt: '2026-09-14',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Switch to your Nigerian brand',
        body:
          'Switch to it from Home first, then tap +, Create event and Ticketed event. Name it and set the format to Online, then pick the event type, vibe tags and genres.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Lagos time',
        body:
          'In step two, set the timezone first: search for Lagos and pick it. Then the date and when the stream starts and ends — it can run past midnight, and Mingla works out the length.',
      },
      {
        title: 'A link, not an address',
        body:
          'Step three is the stream link. Only ticket holders see it.',
      },
      {
        title: 'Cover, photos and theme',
        body:
          'Add a video cover, then up to eight photos underneath, then a colour, a typeface and a little motion.',
      },
      {
        title: 'Price in naira, sell online only',
        body:
          'Name and describe the pass, set the price in naira and how many you are selling. Under Available at, choose Online only so it is not sold at the door. Add a waitlist, allow transfers and save.',
      },
      {
        title: 'Preview and publish',
        body:
          'Keep it public. Step seven shows the event the way guests will see it — publish, and sales open straight away. Every customer Mingla drives your way lands on the live page.',
      },
    ],
  },
  {
    slug: 'sell-tickets-to-a-hybrid-event-in-nigeria',
    episode: 11,
    title: 'Sell tickets to a hybrid event in Nigeria',
    blurb:
      'One event with two ways in — a public address and a private stream link, a capped room tier and an uncapped stream pass.',
    duration: '3:08',
    durationIso: 'PT3M8S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_83lj8x9k',
    uploadedAt: '2026-09-21',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Switch to your Nigerian brand, then pick Hybrid',
        body:
          'On Home, switch to your Nigerian brand, then tap +, Create event and Ticketed event. Name it and set the format to Hybrid — that one choice is what lets the event carry an address and a stream link at once, and a capped ticket next to an uncapped one. Then the event type, the vibe tags and the genres.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'One date, and Lagos time',
        body:
          'In step two, keep it on Single and pick the date, then when doors open and when it ends. Set the timezone to Lagos.',
      },
      {
        title: 'An address and a link, on the same event',
        body:
          'Step three is headed “Venue or online link”, and for a hybrid it is both. Name the venue and pick its address; with Hide address off, the address shows on the public event page and in tickets and confirmation emails. Then add the stream link underneath — that one is shared with ticketed guests only, and never posted publicly.',
      },
      {
        title: 'Cover and photos',
        body:
          'Add a video cover, then the photos that sit under it — guests swipe through them after the video. Up to eight.',
      },
      {
        title: 'The room ticket',
        body:
          'Step five. Name the first ticket, price it in naira, and set the capacity to what the room holds. Turn the waitlist on for when that number runs out, and cap how many one buyer can take. Leave Available at on Online and at the door: buyers see the tier on the public page, and you can also sell it at the door.',
      },
      {
        title: 'The stream pass',
        body:
          'Add a second ticket at the same price, but turn Unlimited capacity on — the Capacity field disappears, because a stream does not sell out. Then set Available at to Online only: there is no door for a stream pass. Available at is set per ticket, not per event.',
      },
      {
        title: 'Public, and a refund policy',
        body:
          'Keep the event public. Then pick a refund policy: Standard is a full refund 14 or more days before the start, half from 7 to 13 days, and none inside 7 days. Guests see those terms before they buy, and you issue refunds from Orders.',
      },
      {
        title: 'One page, both tickets',
        body:
          'Step seven shows the event the way guests will see it. Publish, and both tickets go on sale at once. The live page is tagged in-person + online and carries a ticket box with both tiers in it, and Where you’ll be shows the venue and its address — and says also online. Every customer Mingla drives your way lands on this page.',
      },
    ],
  },
  {
    slug: 'sell-tickets-to-a-hybrid-event-in-new-york',
    episode: 12,
    title: 'Sell tickets to a hybrid event in New York',
    blurb:
      'The same hybrid event on a US brand and Stripe — an address the public sees, a stream link only ticket holders get, and two tickets that behave differently.',
    duration: '3:00',
    durationIso: 'PT3M0S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_u955szer',
    uploadedAt: '2026-09-22',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Create a ticketed event, and pick Hybrid',
        body:
          'On Home, tap +, Create event and Ticketed event. Name it and set the format to Hybrid — that one choice is what lets the event carry an address and a stream link at once, and a capped ticket next to an uncapped one. Then the event type, the vibe tags and the genres.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'One date, and New York time',
        body:
          'In step two, keep it on Single and pick the date, then when doors open and when it ends. The timezone row reads America/New_York, and underneath it says guests see times in this time zone.',
      },
      {
        title: 'An address and a link, on the same event',
        body:
          'Step three is headed “Venue or online link”, and for a hybrid it is both. Name the venue and pick its address. “Hide address until ticket purchase” is on by default — turn it off and the address shows on the public event page and in tickets and confirmation emails. Then add the stream link underneath: that one is shared with ticketed guests only, and never posted publicly.',
      },
      {
        title: 'Cover and photos',
        body:
          'Add a video cover — under fifteen seconds, and Mingla makes a browser-safe copy of it. Then the photos that sit under it, which guests swipe through after the video. Up to eight.',
      },
      {
        title: 'The room ticket',
        body:
          'Step five. Name the first ticket, price it, and set the capacity to what the room holds. Turn the waitlist on for when that number runs out, and cap how many one buyer can take. Leave Available at on Online and at the door: buyers see the tier on the public page, and you can also sell it at the door.',
      },
      {
        title: 'The stream pass',
        body:
          'Add a second ticket at the same price, but turn Unlimited capacity on — the Capacity field disappears, because a stream does not sell out. Then set Available at to Online only: there is no door for a stream pass. Available at is set per ticket, not per event.',
      },
      {
        title: 'Public, and a refund policy',
        body:
          'Keep the event public. Then pick a refund policy: Standard is a full refund 14 or more days before the start, half from 7 to 13 days, and none inside 7 days. Guests see those terms before they buy, and you issue refunds from Orders.',
      },
      {
        title: 'One page, both tickets',
        body:
          'Step seven shows the event the way guests will see it. Publish, and both tickets go on sale at once — the room and the stream, on one page. Every customer Mingla drives your way lands right here.',
      },
    ],
  },
  {
    slug: 'run-a-free-rsvp-night',
    episode: 13,
    title: 'Run a free RSVP night',
    blurb:
      'No tickets, just a list — cap the numbers, let guests bring extras, approve people automatically or one at a time, and take an optional chip-in.',
    duration: '2:18',
    durationIso: 'PT2M18S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_gncrd7ft',
    uploadedAt: '2026-09-22',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Create an RSVP, not a ticketed event',
        body:
          'On Home, switch to the brand you are hosting under, then tap +, Create event and — this time — RSVP event. The app describes it as “Guests reply Going or Not going. No tickets — like a private invite.” It is six steps rather than seven, because there is no Tickets step at all.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Name it, and tag the night',
        body:
          'The format stays In person. Pick an event type, then the vibe tags and the genres — those become the tags guests see on the page. Then a line about the night.',
      },
      {
        title: 'One date, and your timezone',
        body:
          'Step two: pick the date, then when doors open and when it ends. The timezone row shows the one your guests will see the times in.',
      },
      {
        title: 'The venue, and whether the address shows',
        body:
          'Step three takes the venue name and its address. Leave “Hide address until ticket purchase” off and the address shows on the public event page, so people can find you without asking.',
      },
      {
        title: 'Cover and photos',
        body:
          'Add a video cover, then the photos that sit under it — guests swipe through them after the video.',
      },
      {
        title: 'The step that only exists on an RSVP',
        body:
          'Step five. Limit the guest list and set the number the room holds. Let guests bring extras — each extra counts toward your limit, so the number you set is the number that turns up. Start a waitlist for when it fills. Then approvals: auto-approve puts a guest in the moment they tap Going, or you can approve each RSVP yourself.',
      },
      {
        title: 'An optional chip-in, not a ticket price',
        body:
          'Turn on “Let guests chip in”, suggest an amount and set a minimum. Guests pay what they like, or nothing — it stays optional. Chip-ins pay out about a day after each payment, once your bank is added.',
      },
      {
        title: 'Who can see what, then publish',
        body:
          'Keep the guest list private if you would rather people did not see who is going, or hide how many spots are left. Public, plus Mingla’s discovery feed, means anyone can find it. Publish and the invite link goes live immediately — the page shows who is going, how many spots remain, and Going, Maybe or Can’t go.',
      },
    ],
  },
  {
    slug: 'create-an-unlisted-rsvp-event-in-nigeria',
    episode: 14,
    title: 'Create an unlisted RSVP event in Nigeria',
    blurb:
      'An invite-style RSVP night in Lagos: cap the room, approve every guest, hide the public details and share an Unlisted link.',
    duration: '2:33',
    durationIso: 'PT2M33S',
    chapter: 'creating',
    intents: ['Take RSVPs'],
    surfaces: ['iOS'],
    bambooEntryId: '0_8i2089c8',
    uploadedAt: '2026-09-23',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Create an RSVP event',
        body:
          'From Harmattan Club on Home, tap +, Create event and RSVP event. This is a guest list, not a ticket sale: people reply Going or Not going, and the creator has six steps rather than a Tickets step.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Name it, set the atmosphere and describe it',
        body:
          "Name it Members' Table: November and keep it In person. Choose Intimate, Classy and Exclusive, then Afrobeats, R and B, and Jazz. Use the description to tell guests that every RSVP is reviewed.",
      },
      {
        title: 'Set Saturday night in Lagos',
        body:
          'Set Saturday 7 November 2026, from 19:00 to 23:00, and choose Africa/Lagos so guests see the correct local time.',
      },
      {
        title: 'Choose Harmattan Club and keep its address hidden',
        body:
          'Choose Harmattan Club at 12 Ozumba Mbadiwe Road and leave Hide address on. The live page names the venue without exposing the street; the full location is shared only after a guest is going.',
      },
      {
        title: 'Add the dinner cover and gallery',
        body:
          'Add the dinner video as the cover, then add three photos underneath for guests to swipe through.',
      },
      {
        title: 'Make every place deliberate',
        body:
          'Limit the guest list to 40, keep extras off, start a waitlist and choose Approve each RSVP. One RSVP means one place, and you decide who is confirmed.',
      },
      {
        title: 'Offer an optional chip-in',
        body:
          'Turn on chip-ins, suggest ₦500 and set ₦100 as the minimum. It is still optional: guests can RSVP without paying, so this is not a ticket price.',
      },
      {
        title: 'Keep attendance details private',
        body:
          'Keep the guest list private and hide the spots-left count. The live page therefore shows neither attendee names nor the remaining capacity.',
      },
      {
        title: 'Publish Unlisted and share the link',
        body:
          'Choose Unlisted, leave the discovery feed off and publish, then share the live link directly. Unlisted is link-based, not identity-gated: anyone with the link can open the page, but Mingla does not promote it in discovery. The live page keeps both the address and spots-left count hidden.',
      },
    ],
  },
  {
    slug: 'create-a-recurring-event-in-nigeria',
    episode: 15,
    title: 'Create a recurring event in Nigeria',
    blurb:
      'A weekly Lagos event with eight Sunday dates, a ₦100 Rooftop Pass, Paystack payouts and a street address that stays private until purchase.',
    duration: '2:40',
    durationIso: 'PT2M40S',
    chapter: 'creating',
    intents: ['Sell tickets'],
    surfaces: ['iOS'],
    bambooEntryId: '0_vorph0mx',
    uploadedAt: '2026-09-24',
    // Nothing is burned into this render, so the sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Create a ticketed event from Harmattan Club',
        body:
          'Start at Harmattan Club on Home, tap +, Create event and Ticketed event. Keep the format In person: this series has a physical venue and sells a pass for each occurrence.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Name the night and finish the description',
        body:
          'Name it Sunday Rooftop Sessions and choose Club Night. Add Social, Vibrant and Laid-back, then Afrobeats, Afro House and Amapiano. Close the keyboard and review the complete rooftop description before moving on.',
      },
      {
        title: 'Repeat it across eight Sundays',
        body:
          'Start on Sunday 18 October 2026, from 19:00 to 23:00. Choose weekly recurrence, repeat every Sunday, keep eight occurrences and use Africa/Lagos so every date is shown in the right local time.',
      },
      {
        title: 'Choose the venue and withhold its street address',
        body:
          'Choose Harmattan Club at 12 Ozumba Mbadiwe Road and leave Hide address on. The live page can name the venue, but the full location is shared only after a guest gets tickets.',
      },
      {
        title: 'Build the recurring-event look',
        body:
          'Add a static cover and three gallery photos. Use the warm orange theme, Poppins and the Shimmer reveal so every occurrence has the same finished visual identity.',
      },
      {
        title: 'Create the ₦100 Rooftop Pass',
        body:
          'Name the ticket Rooftop Pass, price it at ₦100 and set 60 tickets per night. Sell online and at the door, enable the waitlist, limit each buyer to four and allow transfers. On this Nigerian brand, online naira sales are paid through Paystack.',
      },
      {
        title: 'Keep the event public and the remaining count private',
        body:
          'In Settings, keep the event Public. Leave approval off, keep transfers and in-person payments on, and hide the remaining ticket count from the public page.',
      },
      {
        title: 'Preview, then publish the whole series',
        body:
          'Preview the guest page and check the schedule, pass and privacy choices. Publish the recurring event only when the page is correct; Mingla confirms that all eight occurrences will be created together.',
      },
      {
        title: 'Verify what guests can buy',
        body:
          'On the live page, confirm that guests can choose from eight Sundays, the Rooftop Pass is ₦100, the complete description is readable and the street address remains private until they get tickets.',
      },
    ],
  },
  {
    slug: 'create-and-submit-your-venue',
    episode: 16,
    title: 'Create and submit your venue',
    blurb:
      'Create a complete Brooklyn venue listing with saved hours, six photos, a true video cover, public details and reservations, then submit it to Mingla for review.',
    duration: '2:38',
    durationIso: 'PT2M38S',
    chapter: 'creating',
    intents: ['Run a venue'],
    surfaces: ['iOS'],
    bambooEntryId: '0_btn0u3q2',
    uploadedAt: '2026-09-25',
    // Nothing is burned into this render, so the reviewed sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Start a venue listing from Home',
        body:
          'In Mingla Host, open + from Home and choose Create venue listing. Enter Lantern Room and check the venue directory before creating anything new.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
      {
        title: 'Create a fresh Restaurant listing',
        body:
          'When the directory has no correct Lantern Room match, choose to create from scratch and select Restaurant. This starts the nine-step venue listing without changing an unrelated place.',
      },
      {
        title: 'Choose the Brooklyn address',
        body:
          'Search for 61 Wythe Avenue and select the complete Brooklyn, New York result. Review the chosen street address before continuing.',
      },
      {
        title: 'Confirm the public name and link',
        body:
          'Keep Lantern Room as the listing name and check its available public-page address. This is the name and link guests will see after Mingla approves the venue.',
      },
      {
        title: 'Set the weekly opening hours',
        body:
          'Group Monday to Friday at 17:00–23:00, then group Saturday and Sunday at 12:00–23:00. The final Venue Hub proof confirms both saved service periods.',
      },
      {
        title: 'Add the six venue photos',
        body:
          'Choose the six existing Lantern Room venue photos, add them together and wait for the complete gallery before continuing.',
      },
      {
        title: 'Use a short venue video as the cover',
        body:
          'Upload a short venue video, wait for the green ready confirmation, choose Use this cover and then continue. A venue cover is one video, not a two-picture selection.',
      },
      {
        title: 'Add contact, spend and reservation details',
        body:
          'Add the public phone, email and website, set the typical spend to $25–$75, then turn reservations on. Mingla guides the remaining reservation setup after approval.',
      },
      {
        title: 'Review, submit and verify In review',
        body:
          'Review the cover, six photos, name, Restaurant category, address, contact details, spend and reservation choice, then Submit for review. The success screen says the listing is not live yet; Venue Hub shows In review, the saved weekday and weekend hours, and the reservation settings below.',
      },
    ],
  },
  {
    slug: 'polish-your-listing-and-go-live',
    episode: 17,
    title: 'Polish your listing and go live',
    blurb:
      'Polish a venue listing while it is in review, correct its hours, check the video cover, gallery and public details, save honest venue-fit answers, then verify the approved Live on Mingla page.',
    duration: '2:05',
    durationIso: 'PT2M5S',
    chapter: 'creating',
    intents: ['Run a venue'],
    surfaces: ['iOS'],
    bambooEntryId: '0_dmy8rvuu',
    uploadedAt: '2026-09-26',
    // Nothing is burned into this render, so the reviewed sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Review the listing while it is In review',
        body:
          'Open Lantern Room from Venue Hub while Mingla is reviewing it. This is the moment to polish the guest-facing details before approval, not a claim that the listing is live already.',
      },
      {
        title: 'Check reservations and protected details',
        body:
          'In Settings, confirm reservations are on, fees are off and the no-show policy is correct. Name, address and category are protected identity fields; use Request a change rather than editing them silently.',
      },
      {
        title: 'Correct Sunday closing time',
        body:
          'Open Sunday, change its closing time from 23:00 to 22:00, confirm twenty-two hundred and choose Save hours. The public proof at the end must show Sunday 12:00–22:00.',
      },
      {
        title: 'Check Deck readiness',
        body:
          'Open Edit photos and details. Confirm that the cover is a real venue video and that the gallery carries the six clear Lantern Room photos already supplied.',
      },
      {
        title: 'Add the public website and check spend',
        body:
          'Add https://lanternroom.example as the public website and confirm the typical spend is $25–$75 before moving on.',
      },
      {
        title: 'Answer the venue-fit questions',
        body:
          'Answer every quick question honestly: groups, live music, reservations, meals, drinks, vegetarian options and service types. These answers set accurate guest expectations.',
      },
      {
        title: 'Save the profile changes',
        body:
          'Choose Save changes and wait for the Changes saved confirmation. The listing remains In review while Mingla checks the submitted profile.',
      },
      {
        title: 'Confirm the green Live on Mingla badge',
        body:
          'After Mingla approves the listing, return Home and reopen Lantern Room from Recent. The green Live on Mingla badge is the proof that the public listing is now available.',
      },
      {
        title: 'Audit the public venue page',
        body:
          'Open the preview and verify the video cover, gallery, Restaurant category, New York location, title, $25–$75 spend, current status and Booking Available. Then check the recommendation, map, street address, weekly hours with Sunday 12:00–22:00, and the Reserve a table action.',
      },
    ],
  },
  {
    slug: 'build-your-menu',
    episode: 18,
    title: 'Build your menu',
    blurb:
      'Build a venue menu in Mingla Host: categories, dishes with a guest price and a private cost, choices, a service window and a cheaper smaller portion, then reorder, 86 a dish and check the public menu.',
    duration: '4:03',
    durationIso: 'PT4M3S',
    chapter: 'creating',
    intents: ['Run a venue'],
    surfaces: ['Web', 'iOS'],
    bambooEntryId: '0_e1h5mw0g',
    uploadedAt: '2026-10-05',
    // Nothing is burned into this render, so the reviewed sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Open the Menu tab',
        body:
          'Open Lantern Room in Venue Hub and move along the tabs to Menu. Evening Plates is already on the menu; tap Add a category to start a new one.',
      },
      {
        title: 'Add a Mains category',
        body:
          'Name the category Mains, add the line guests see under it, then choose Add category. Mains now sits on your menu.',
      },
      {
        title: 'Add a dish with a price and a private cost',
        body:
          'In Mains, tap Add item. Name the dish Lantern Burger and set the guest price to $22. Then add what the dish costs you: only you see it, guests never do.',
      },
      {
        title: 'Allow notes and choose where it is made',
        body:
          'Turn on Let guests add a note, choose Kitchen under Where it is made, and save. Lantern Burger now shows at $22.00 in Mains.',
      },
      {
        title: 'Add a required choice',
        body:
          'Edit the burger and add a choice. Ask How should we cook it?, make it Pick one and Required, add three ways to cook it, then add the group.',
      },
      {
        title: 'Add optional add-ons with their own prices',
        body:
          'Add a second group called Add-ons. Make it Pick several and optional, up to three. Each add-on can carry its own price, such as Bacon +$3 or Avocado +$3. Both groups are saved on the one dish.',
      },
      {
        title: 'Give a category a service window',
        body:
          'Open Late Bites and set its service window to 22:00–23:00, every day.',
      },
      {
        title: 'Let a smaller portion cost less',
        body:
          'On the Hibiscus Spritz, add a Make it group. A smaller portion can cost less: type a minus. Zero-proof is entered as -4, so it costs four dollars less.',
      },
      {
        title: 'Build the rest of the menu and put it in order',
        body:
          'Build the other categories the same way: small plates, mains with sides or a meal option, late bites with a heat level, desserts, and drinks with a spirit or a size. Put your categories in order, move a dish with the arrows and wait for Order saved.',
      },
      {
        title: 'Mark a dish 86',
        body:
          'Mark a dish 86\'d and it disappears from your public menu. In the video the Palm Wine Margarita is 86\'d and no longer shows under Cocktails & Drinks.',
      },
      {
        title: 'Check your public menu',
        body:
          'Ordering through Mingla is off by default, and then your public menu shows your dishes, their descriptions and prices. Choices are shown to guests only when ordering is on. With ordering switched on for the demo, a guest picks medium rare, bacon and avocado, a required choice must be picked before a dish can be added, and the burger comes to $28 with its add-ons.',
      },
      {
        title: 'Do the same on desktop',
        body:
          'Everything also works on desktop at host.usemingla.com. Open Menu, edit a dish to change its price, cost and choices, and check the public menu with ordering off and on.',
        links: [{ label: 'host.usemingla.com', href: 'https://host.usemingla.com' }],
      },
    ],
  },
  {
    slug: 'build-your-guest-list-and-groups',
    episode: 19,
    title: 'Build your guest list and groups',
    blurb:
      'Build your guest list in Mingla Host: add a person by hand, import a CSV after checking the preview, gather people into a group, then start an email or SMS campaign to that group.',
    duration: '1:40',
    durationIso: 'PT1M40S',
    chapter: 'selling',
    intents: ['Market to customers'],
    surfaces: ['Web'],
    bambooEntryId: '0_r4uiil4e',
    uploadedAt: '2026-10-06',
    // Nothing is burned into this render, so the reviewed sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Open People in Blast',
        body:
          'In Blast, open People. Your book holds the people who gave your brand their details. It starts empty.',
      },
      {
        title: 'Add a person by hand',
        body:
          'Click Add, then type their name and an email or a phone number. For a phone number, pick the country first, then type the number. Click Add person, and they are in your book.',
      },
      {
        title: 'Import a CSV file',
        body:
          'To bring in a whole list, click Import and choose a CSV file. Mingla matches your name, email and phone columns for you. Columns it does not need are ignored.',
      },
      {
        title: 'Check the preview, then import',
        body:
          'The preview shows what will happen before anything is added. Confirm you have permission to contact them, then import. In the video, twelve people are added and the book now has thirteen contacts.',
      },
      {
        title: 'Create a group',
        body:
          'Groups organise people for focused campaigns. Click Create group and name it, such as Regulars. Then choose Select from Book and tick the people you want.',
      },
      {
        title: 'Review and create the group',
        body:
          'Review the group to see how many people are in it. Nothing is sent now, and you can change the group anytime. Create the group, and it is ready.',
      },
      {
        title: 'Start a campaign to the group',
        body:
          'On the group page, click Start campaign. The group is already the audience. Write it as an email or an SMS.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
    ],
  },
  {
    slug: 'send-a-campaign-to-a-group',
    episode: 20,
    title: 'Send a campaign to a group',
    blurb:
      'Send an email campaign to a group in Mingla Host: pick the audience, write and format the email, add an event card and a link, send it after the review, then open the sent campaign to see how it did.',
    duration: '1:40',
    durationIso: 'PT1M40S',
    chapter: 'selling',
    intents: ['Market to customers'],
    surfaces: ['Web'],
    bambooEntryId: '0_rg1i0r09',
    uploadedAt: '2026-10-07',
    // Nothing is burned into this render, so the reviewed sidecar track is the caption.
    hasCaptions: true,
    steps: [
      {
        title: 'Start a campaign and pick an audience',
        body:
          'In Blast, start a new campaign, then pick an audience. Send it to your whole book, a group, or an automatic group of buyers. In the video, the audience is the VIP guests group.',
      },
      {
        title: 'Write the email',
        body:
          'Write a subject, then the email itself. Format your text with bold and italic from the toolbar.',
      },
      {
        title: 'Add an event card',
        body:
          'Click + Event and choose one of your events. The email shows an event card with the date and a Get tickets button.',
      },
      {
        title: 'Add a link',
        body:
          'Open the three-dot menu and choose Link. Paste the address, write the words your reader will see, then click Insert. The preview on the right shows the email as you write.',
      },
      {
        title: 'Schedule it or send it now',
        body:
          'To send it later, pick a date and time with Schedule send. To send it now, check the review: it shows the audience and how many people can be reached. Nothing sends until you click Send now.',
      },
      {
        title: 'See how it did',
        body:
          'The campaign shows as sent in Campaigns, and Overview shows how many emails were delivered and opened. Open a sent campaign to see who it reached, deliveries, opens, link clicks, bounces and unsubscribes. Opens are an estimate, so treat them as a trend. Link clicks are the stronger signal.',
        links: [{ label: 'Mingla Host · usemingla.com/host', href: 'https://usemingla.com/host' }],
      },
    ],
  },
  {
    slug: 'discount-codes',
    episode: 21,
    title: 'Create and share a discount code',
    blurb:
      'Create a code in Mingla Host, choose exactly where it works and how it combines, then share it or check its results.',
    duration: '0:00',
    durationIso: 'PT0S',
    chapter: 'selling',
    intents: ['Sell tickets', 'Run a venue', 'Market to customers'],
    surfaces: ['Web', 'iOS', 'Android'],
    bambooEntryId: null,
    uploadedAt: '2026-10-22',
    hasCaptions: false,
    steps: [
      {
        title: 'Open your brand’s Discounts page',
        body:
          'In Mingla Host, open your brand, then Discounts. Choose Create discount and keep Code selected.',
      },
      {
        title: 'Name it and enter the code',
        body:
          'The name appears on receipts. The code is what buyers type. Mingla removes spaces and hyphens and uses capital letters.',
      },
      {
        title: 'Choose the value and where it works',
        body:
          'Pick percent off or amount off. Apply it to the whole brand, listing types, selected listings or individual items. Disabled or unavailable rows cannot be selected.',
      },
      {
        title: 'Choose every rule that fits your offer',
        body:
          'You choose whether it combines with nothing, automatic discounts only or any eligible discount. You can also set start and end times, total uses, uses per buyer and a minimum spend.',
      },
      {
        title: 'Check the preview, then create it',
        body:
          'The preview shows eligible prices. Create the discount when it looks right. From the Discounts list you can pause, edit or end it, share it in a Blast, and open Results.',
      },
    ],
  },
  {
    slug: 'sale-prices-and-automatic-discounts',
    episode: 22,
    title: 'Set sale prices and automatic discounts',
    blurb:
      'Lower a public price for a time, or give eligible buyers an automatic deal, without changing the original list price.',
    duration: '0:00',
    durationIso: 'PT0S',
    chapter: 'selling',
    intents: ['Sell tickets', 'Run a venue'],
    surfaces: ['Web', 'iOS', 'Android'],
    bambooEntryId: null,
    uploadedAt: '2026-10-22',
    hasCaptions: false,
    steps: [
      {
        title: 'Choose a sale price or an automatic discount',
        body:
          'Open Brand → Discounts. Create an Automatic discount from the Discounts tab, or open Prices and select one ticket, menu item or reservation deposit to start a sale.',
      },
      {
        title: 'Keep the list price as the reference',
        body:
          'A sale price must be above zero and lower than the list price. Mingla keeps the list price unchanged and shows buyers the confirmed sale from the server.',
      },
      {
        title: 'Choose when it ends',
        body:
          'You can choose an end date. Ticket sales can end after a number sold, and menu-item sales can repeat on selected weekdays and local times.',
      },
      {
        title: 'Choose what it can combine with',
        body:
          'All permitted combination choices stay visible: nothing else, automatic discounts, or any eligible discount. Sale prices and automatic discounts default to the broad choice, but you stay in control.',
      },
      {
        title: 'Remember the door-price rule',
        body:
          'Online buyers can receive an eligible sale or automatic discount. Door Sales always charge the ticket’s list price.',
      },
    ],
  },
  {
    slug: 'allow-discounts-switch',
    episode: 23,
    title: 'Use the Allow discounts switch',
    blurb:
      'Decide which events, tickets, menu items and reservation deposits can receive a discount.',
    duration: '0:00',
    durationIso: 'PT0S',
    chapter: 'selling',
    intents: ['Sell tickets', 'Run a venue'],
    surfaces: ['Web', 'iOS', 'Android'],
    bambooEntryId: null,
    uploadedAt: '2026-10-22',
    hasCaptions: false,
    steps: [
      {
        title: 'Find the switch where you set the price',
        body:
          'Use Brand → Discounts → Prices for a full list, or open a published ticket, saved menu item, paid reservation deposit or published event and find Allow discounts there.',
      },
      {
        title: 'Turn it off when that price must stay fixed',
        body:
          'Off means codes, automatic discounts and sale prices cannot lower that item at checkout. The original list price is unchanged.',
      },
      {
        title: 'Turn it on when the item may join eligible deals',
        body:
          'On lets the server consider that item for discounts. The buyer still receives only deals whose dates, limits, scope and combination rules all match.',
      },
      {
        title: 'Use event and item controls together',
        body:
          'An event can allow discounts while a particular ticket does not. You choose at both levels. Door Sales remain full price regardless of these online settings.',
      },
    ],
  },
  {
    slug: 'referrals-and-earnings',
    episode: 24,
    title: 'Run referrals and track your earnings',
    blurb:
      'Create a host-funded referral offer, share a personal earning link, and understand every reward status.',
    duration: '0:00',
    durationIso: 'PT0S',
    chapter: 'selling',
    intents: ['Sell tickets', 'Run a venue', 'Get paid', 'Market to customers'],
    surfaces: ['Web', 'iOS', 'Android'],
    bambooEntryId: null,
    uploadedAt: '2026-10-24',
    hasCaptions: false,
    steps: [
      {
        title: 'Hosts create the offer and set the budget',
        body:
          'In Mingla Host, open a brand and choose Referrals. Pick who may promote it, which listings qualify, the reward type and the schedule. Tracking-only links measure sales without creating a reward.',
        links: [{ label: 'Mingla Host', href: 'https://host.usemingla.com' }],
      },
      {
        title: 'Explorers share a personal earning link',
        body:
          'On an eligible event, after a purchase or from Earnings & rewards, choose Share & earn. The public page says who shared it only when that person chose to share their identity, and it reveals only a first name and avatar.',
      },
      {
        title: 'Read reward status in plain English',
        body:
          'On the way means the purchase is still inside its event or refund window. Ready means Mingla can include it in an automatic payout. Paid means the provider completed it. A refund can reverse all or part of a reward. This history is not a stored balance and there is no withdrawal button.',
      },
      {
        title: 'Know who pays each fee',
        body:
          'The host funds the referral reward. Mingla deducts its 5% referral service fee from that reward, so it does not increase the buyer total. The person receiving cash absorbs any transfer fee charged by Stripe or Paystack. Voucher and perk rewards have no cash transfer fee.',
      },
      {
        title: 'Claim guest rewards with the same email',
        body:
          'If a reward was earned before sign-in, open the private claim link and sign in with the exact email that received it. Claim links expire and are single-use; Mingla never exposes the token in the wallet or public share page.',
      },
    ],
  },
  {
    slug: 'become-a-mingla-creator',
    episode: 25,
    title: 'Become a Creator and complete paid gigs',
    blurb:
      'Verify your Creator profile, choose paid briefs, agree the work, publish it and get paid safely through Mingla.',
    duration: '0:00',
    durationIso: 'PT0S',
    chapter: 'selling',
    intents: ['Get set up', 'Get paid', 'Market to customers'],
    surfaces: ['iOS', 'Android'],
    bambooEntryId: null,
    uploadedAt: '2026-10-26',
    hasCaptions: false,
    steps: [
      {
        title: 'Get Mingla Explorer',
        body:
          'Creators use Mingla Explorer, the Mingla app for iPhone and Android. Mingla Host is the app hosts use to hire you, so you don’t need it.',
        links: [
          { label: 'Mingla · App Store', href: 'https://apps.apple.com/app/id6760440898' },
          {
            label: 'Mingla · Google Play',
            href: 'https://play.google.com/store/apps/details?id=com.mingla.app.v2',
          },
        ],
      },
      {
        title: 'Set up Creator mode in Explorer',
        body:
          'Open the Profile tab and scroll to Creator programs. Tap Earn with Mingla, then Make videos for hosts, then Start setup. Finish all six parts: Profile, Rates, Showcase video, Verify a social account, Payout account and Agreement. Hosts only see you once all six are done, and never see your handles or contact details until they hire you. Started already? Tap You’re a Mingla Creator, then Continue setup.',
      },
      {
        title: 'Browse briefs and send interest',
        body:
          'In Explorer, open Creator and choose Find gigs. Filter by city or format, or show your saved gigs. A public brief shows enough to decide without revealing the host. Send a package and quote; this does not charge anyone.',
      },
      {
        title: 'Accept only the exact funded terms',
        body:
          'The offer names the work, fee, booking fee, usage period, shoot window and post deadline. You or the host can propose structured changes before capture. Once funded, the creator fee cannot be changed quietly.',
      },
      {
        title: 'Use the shared workspace from shoot to posts',
        body:
          'Confirm the shoot plan, write or review the script, upload the video, handle the included fix round and submit public post links. Automatic deadlines and reminders are visible in the same timeline.',
      },
      {
        title: 'Get released or open a dispute',
        body:
          'Mingla verifies the required posts before releasing the creator fee. Either side can open a structured dispute, offer a partial outcome and see the final decision. Rate one another only after the contract completes.',
      },
    ],
  },
  {
    slug: 'mingla-local-independent-reviews',
    episode: 26,
    title: 'Join Local and publish independent reviews',
    blurb:
      'Apply for a city seat, choose an eligible place independently, submit one honest monthly review and track its payout.',
    duration: '0:00',
    durationIso: 'PT0S',
    chapter: 'selling',
    intents: ['Get set up', 'Get paid', 'Run a venue'],
    surfaces: ['Web', 'iOS', 'Android'],
    bambooEntryId: null,
    uploadedAt: '2026-10-26',
    hasCaptions: false,
    steps: [
      {
        title: 'Apply only where applications are open',
        body:
          'Choose an open city, share public work samples and explain the local perspective you can contribute. The application status stays visible; applying does not reserve a paid action or charge a place.',
      },
      {
        title: 'Choose independently and disclose conflicts',
        body:
          'Each monthly seat can choose one eligible place. Recent coverage, paid relationships and personal ties can block a selection. The place cannot buy, choose or approve the review.',
      },
      {
        title: 'Visit as a customer and submit the real experience',
        body:
          'Pay normally, record the actual visit date, write a useful 300–2,000 character review, upload one short review video and link the public social post with the required Mingla Local disclosure.',
      },
      {
        title: 'Track review, publication and payment',
        body:
          'Independent review can approve the submission or request changes. Published reviews appear on the Local’s profile and the place card. Approved months pay through the verified provider account; provider transfer fees are absorbed by the recipient.',
      },
      {
        title: 'Places may reply once',
        body:
          'A verified claimed place can post one public reply from Mingla Host and edit it for 24 hours. It cannot remove, rewrite or pre-approve the Local review.',
      },
    ],
  },

]

export const helpVideoForSlug = (slug: string): HelpVideoRecord | null =>
  HELP_VIDEOS.find((v) => v.slug === slug) ?? null

export const helpVideoPath = (slug: string): string => `/help/${slug}`

/**
 * Public HLS ladder for a Bamboo entry. Safari plays it natively; hls.js elsewhere.
 *
 * Bamboo Cloud is Kaltura underneath, so this is Kaltura's `playManifest`. The
 * partner segment is load-bearing in Kaltura's own docs but demonstrably is not
 * here — the entry resolves by id alone, and every partner value returns the
 * same four-rung master (360p→1080p). It is pinned to 0 rather than guessed.
 *
 * The obvious-looking `/api/entry/{id}/flavors/playlist.m3u8` is a trap: it
 * answers 200 with a ZERO-byte body and the correct mpegurl content type, so a
 * player built on it fails silently and a curl status check calls it healthy.
 */
export const bambooHlsUrl = (entryId: string): string =>
  `https://cdnapi.bamboo-cloud.com/p/0/sp/000/playManifest/entryId/${entryId}/format/applehttp/protocol/https/a.m3u8`

/** Poster frame for an entry, used as the player's `poster` and as og:image. */
export const bambooPosterUrl = (entryId: string, width = 1280): string =>
  `https://cdnapi.bamboo-cloud.com/p/0/sp/000/thumbnail/entry_id/${entryId}/width/${width}`

export const helpVideosInChapter = (chapter: HelpChapterId): readonly HelpVideoRecord[] =>
  HELP_VIDEOS.filter((v) => v.chapter === chapter).sort((a, b) => a.episode - b.episode)

/** Same-origin caption track, or null when the video has none. */
export const helpCaptionsUrl = (v: HelpVideoRecord): string | null =>
  v.hasCaptions ? `/help/captions/${v.slug}.vtt` : null
